import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import http from 'http'
import pino from 'pino'
import QRCode from 'qrcode'

const PORT = process.env.PORT || 3001
const AUTH_DIR = process.env.AUTH_DIR || './auth'
const logger = pino({ level: 'silent' })

let sock = null
let isConnected = false
let currentQR = null

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const { version } = await fetchLatestBaileysVersion()

  sock = makeWASocket({ version, auth: state, printQRInTerminal: false, logger })

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      currentQR = qr
      console.log('\n📱 Abra no navegador para escanear: http://localhost:' + PORT + '/qr\n')
    }

    if (connection === 'close') {
      isConnected = false
      currentQR = null
      const code = (lastDisconnect?.error instanceof Boom)
        ? lastDisconnect.error.output.statusCode : 0
      if (code === DisconnectReason.loggedOut) {
        console.log('❌ Deslogado. Delete a pasta auth/ e reinicie.')
      } else {
        console.log('🔄 Reconectando...')
        setTimeout(connect, 3000)
      }
    }

    if (connection === 'open') {
      isConnected = true
      currentQR = null
      console.log('✅ WhatsApp conectado! Pronto para enviar mensagens.')
    }
  })
}

// ─── HTTP server ──────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {

  // QR Code page — abre no navegador
  if (req.method === 'GET' && req.url === '/qr') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.writeHead(200)

    if (isConnected) {
      return res.end(`<!DOCTYPE html><html><body style="text-align:center;font-family:sans-serif;padding:60px;background:#f0fdf4">
        <div style="font-size:64px">✅</div>
        <h2 style="color:#16a34a">WhatsApp Conectado!</h2>
        <p style="color:#555">O serviço está pronto para enviar mensagens.</p>
      </body></html>`)
    }

    if (!currentQR) {
      return res.end(`<!DOCTYPE html><html><head><meta http-equiv="refresh" content="2"></head>
        <body style="text-align:center;font-family:sans-serif;padding:60px;background:#fafafa">
        <div style="font-size:48px">⏳</div>
        <h2>Aguardando QR Code...</h2>
        <p style="color:#888">Esta página atualiza automaticamente</p>
      </body></html>`)
    }

    const qrDataUrl = await QRCode.toDataURL(currentQR, { width: 320, margin: 2 })
    return res.end(`<!DOCTYPE html><html>
      <head><title>WhatsApp QR Code</title><meta http-equiv="refresh" content="20"></head>
      <body style="text-align:center;font-family:sans-serif;padding:40px;background:#fafafa">
        <h2>📱 Conectar WhatsApp</h2>
        <p style="color:#555;max-width:400px;margin:0 auto 20px">
          Abra o WhatsApp → toque em <strong>⋮ Menu</strong> →
          <strong>Aparelhos conectados</strong> → <strong>Conectar um aparelho</strong>
        </p>
        <img src="${qrDataUrl}" style="border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,0.1)" />
        <p style="color:#aaa;font-size:13px;margin-top:16px">QR Code expira em ~20s — página atualiza automaticamente</p>
      </body></html>`)
  }

  // Health check
  if (req.method === 'GET' && req.url === '/health') {
    res.setHeader('Content-Type', 'application/json')
    res.writeHead(200)
    return res.end(JSON.stringify({ connected: isConnected }))
  }

  // Enviar mensagem
  if (req.method === 'POST' && req.url === '/send') {
    res.setHeader('Content-Type', 'application/json')
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', async () => {
      try {
        const { phone, message } = JSON.parse(body)

        if (!isConnected || !sock) {
          res.writeHead(503)
          return res.end(JSON.stringify({ error: 'WhatsApp não conectado' }))
        }

        const jid = phone.replace(/\D/g, '') + '@s.whatsapp.net'
        await sock.sendMessage(jid, { text: message })
        console.log(`📤 Mensagem enviada → ${phone}`)
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true }))
      } catch (err) {
        console.error('Erro ao enviar:', err)
        res.writeHead(500)
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
    return
  }

  res.writeHead(404)
  res.end()
})

server.listen(PORT, () => {
  console.log(`\n🚀 WhatsApp Service rodando → http://localhost:${PORT}`)
  console.log('Iniciando conexão com o WhatsApp...')
  connect()

  // Keepalive: pinga o próprio serviço a cada 4 minutos para não dormir no Railway
  const selfUrl = process.env.SELF_URL
  if (selfUrl) {
    setInterval(async () => {
      try {
        const res = await fetch(`${selfUrl}/health`)
        const data = await res.json()
        console.log('[keepalive] ping ok — connected:', data.connected)
      } catch (err) {
        console.warn('[keepalive] ping falhou:', err.message)
      }
    }, 4 * 60 * 1000)
    console.log(`[keepalive] Auto-ping ativo a cada 4 min → ${selfUrl}`)
  }
})

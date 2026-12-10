import { createServer, request } from 'node:http'
import { pensionCredential } from './credential.js'
import { config } from './init.js'
import { createClient, handleErrors } from './gataca.js'

const gataca = createClient(config, config.template)

const statusMap = {
  'PENDING': 0,
  'READY': 1,
  'INVALID': 2,
  'ISSUED': 1,
}

async function createOffer() {
  const resp = await gataca.request(config.offer_url, {
    method: 'POST',
    body: { "group": config.template }
  })
  if (!resp.ok) {
    console.error(`Credential offer failed: ${resp.status}`, await resp.text())
    return null
  }
  const offer = await resp.json()
  console.log(resp.status, 'credential offer', offer.credential_offer_uri)
  return offer
}

async function checkStatus(sessionId) {
  const statusResp = await gataca.request(`${config.admin_url}/${sessionId}`)
  if (!statusResp.ok) {
    console.error(`Status check failed: ${statusResp.status}`, await statusResp.text())
    return { result: statusMap.INVALID }
  }
  const json = await statusResp.json()
  const status = json.status
  console.log(statusResp.status, status, statusMap[status])
  return { result: statusMap[status] }
}

async function issueCredential(sessionId) {
  const resp = await gataca.request(`${config.admin_url}/${sessionId}/credentials`, {
    method: 'PATCH',
    body: [pensionCredential]
  })
  if (!resp.ok) {
    console.error(`Issuing failed: ${resp.status}`, await resp.text())
    return
  }
  const processes = await resp.json()
  console.log(resp.status, JSON.stringify(processes, null, 2))
}

const handleRequests = async function (req, res) {
  let match
  if (match = req.url.match(/^\/status\/(.*)/)) {
    const sessionId = match[1]
    const statusObject = await checkStatus(sessionId)
    // console.log(statusObject)
    res.setHeader("Content-Type", "'application/json'")
    res.writeHead(200)
    res.end(JSON.stringify(statusObject))
    return false
  }
  else if (match = req.url.match(/^\/issue\/(.*)/)) {
    const sessionId = match[1]
    await issueCredential(sessionId)
    res.setHeader("Content-Type", "text/html")
    res.writeHead(200)
    res.end(`<!DOCTYPE html>
<html>
 <meta charset="UTF-8">
 <title>Myöntö onnistui</title>
 <h1>Sehän sujui näppärästi!</h1>
 <p>Sinulla pitäisi nyt olla eläketodiste digikukkarossasi.</p>
 <p>Testaapa seuraavaksi <a href="https://verifier.gataca.pensiondemo.findy.fi/">todisteen esittämistä</a>!</p>
</html>`)
    return false
  }
  else if (req.url !== '/') {
    res.setHeader("Content-Type", "text/plain")
    res.writeHead(404)
    res.end(`Not Found`)
    return false
  }

  const offer = await createOffer()
  const offerUri = offer?.credential_offer_uri
  if (!offer || !offerUri) {
    console.warn('No credential offer!')
    res.setHeader("Content-Type", "text/html")
    res.writeHead(200)
    res.end(`<!DOCTYPE html>
<html>
 <meta charset="UTF-8">
 <title>Virhe</title>
 <h1>Virhe</h1>
</html>`)
    return false
  }
  const credOffer = new URL(offerUri)?.searchParams?.get('credential_offer_uri');
  // console.log(offer, offerUri, credOffer)
  const sessionId = new URL(credOffer)?.pathname?.split("/")?.pop()

  res.setHeader("Content-Type", "text/html")
  res.writeHead(200)
  res.end(`<!DOCTYPE html>
<html>
 <meta charset="UTF-8">
 <title>Eläketodiste Gatacan kautta myönnettynä</title>
 <script type="module" src="https://unpkg.com/@gataca/qr@2.0.4/dist/gatacaqr/gatacaqr.esm.js"></script>
 <script nomodule="" src="https://unpkg.com/@gataca/qr@2.0.4/dist/index.js"></script>
 <body style="text-align: center;">
  <img src="https://upload.wikimedia.org/wikipedia/fi/e/e3/Kansanel%C3%A4kelaitoksen_logo.svg" alt="Kela" style="height: 100px;" />
  <h1>Heippa vahvasti tunnistettu asiakas!</h1>
  <p>Skannaapa oheinen QR-koodi digikukkarollasi niin laitetaan sinne eläketodistetta tulemaan...</p>
  <gataca-qr id="gataca-qr" polling-frequency="3" session-timeout="300" autostart="true" style="display: block; width: 256px; margin: 0 auto;" v-2="true"></gataca-qr>
  <script>
   const qr = document.getElementById('gataca-qr')
   var count = 0
   var ok = true
   qr.errorCallback = (e) => {
    console.error(e)
   }
   qr.successCallback = (data, token) => {
    document.location.href = '/issue/${sessionId}'
   }
   qr.createSession = () => {
    return {
     sessionId: '${sessionId}',
     authenticationRequest: '${offerUri}'
    }
   }
   qr.checkStatus = async () => {
    const statusUrl = '/status/${sessionId}'
    const response = await fetch(statusUrl)
    const obj = await response.json()
    return obj
   }
   // (async () => {
   //   await customElements.whenDefined('gataca-qr')
   // })()
  </script>
 </body>
</html>`)
}

// log in at startup so bad credentials show up in the log right away
await gataca.login().catch(e => console.error(e.message))

const server = createServer(handleErrors(handleRequests));
server.listen(config.issuer_port, config.server_host, () => {
    console.log(`Issuer server is running on http://${config.server_host}:${config.issuer_port}`);
});

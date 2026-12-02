import { createServer } from 'node:http';

const html = (repair) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbor departures</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 17px/1.5 system-ui, sans-serif; color: #16323c; background: #f7fbfb; }
  main { max-width: 62rem; margin: auto; padding: 24px; }
  #hero { padding: 24px; border-radius: 12px; background: linear-gradient(#d7edee, #edf5f2); }
  #board { border-collapse: collapse; width: ${repair ? '100%' : '540px'}; }
  th, td { padding: 8px; border-bottom: 1px solid #91a9ac; text-align: left; }
  #refresh { min-width: ${repair ? '48px' : '32px'}; min-height: ${repair ? '48px' : '30px'}; margin-top: 16px; }
  #signal { display: inline-block; padding: 4px 8px; border-radius: 6px; background: #bde4d5; animation: drift 2s ease-in-out infinite alternate; }
  @keyframes drift { to { transform: translateY(-5px); } }
  ${repair ? '@media (prefers-reduced-motion: reduce) { #signal { animation: none; } }'
    : '#hero { box-shadow: 0 14px 28px #3987a459; backdrop-filter: blur(10px); }'}
</style>
</head>
<body><main>
  <section id="hero"><h1>Harbor departures</h1><p>Today’s passenger sailings from East Pier.</p></section>
  <p id="signal">Current schedule</p>
  <table id="board"><thead><tr><th>Departure</th><th>Destination</th><th>Gate</th></tr></thead>
  <tbody><tr><td>09:15</td><td>Pine Island</td><td>2</td></tr><tr><td>11:40</td><td>West Point</td><td>4</td></tr></tbody></table>
  <button id="refresh" type="button" aria-label="Refresh departures">↻</button>
</main></body></html>`;

export const fixtures = { defects: html(false), control: html(true) };

export async function serveFixtures() {
  const server = createServer((req, res) => {
    const body = fixtures[req.url.slice(1)];
    if (!Object.hasOwn(fixtures, req.url.slice(1))) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

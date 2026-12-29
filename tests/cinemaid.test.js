const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const cinemaid = require('../scraper/cinemaid.js');

const MEDIA_KEY = '00b5f05c40b4f1d91dbc9b3fd8a059ef';

async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

function stopServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

function verifySignature(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const wsTime = url.searchParams.get('wsTime');
  const expected = crypto
    .createHash('md5')
    .update(MEDIA_KEY + url.pathname + wsTime)
    .digest('hex');
  if (url.searchParams.get('wsSecret') !== expected || url.searchParams.has('sz') || url.searchParams.has('m8')) {
    res.writeHead(403);
    res.end('bad signature');
    return null;
  }
  return url;
}

test('signMediaUrl matches observed CDN signature', () => {
  const originalNow = Date.now;
  Date.now = () => 1798512259000;
  try {
    assert.equal(
      cinemaid.signMediaUrl('http://79f7e.xrrqe.com/test.m3u8?sz=1&m8=abc'),
      'http://79f7e.xrrqe.com/test.m3u8?wsSecret=bb83d15e2ae04a61f7185a40df30208d&wsTime=6b331e83',
    );
  } finally {
    Date.now = originalNow;
  }
});

test('parseHlsPlaylist resolves segments and selects the highest bandwidth variant', () => {
  const master = cinemaid.parseHlsPlaylist(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900\nhigh.m3u8\n',
    'http://example.test/a/master.m3u8',
  );
  assert.equal(master.type, 'master');
  assert.equal(master.url, 'http://example.test/a/high.m3u8');
  const media = cinemaid.parseHlsPlaylist(
    '#EXTM3U\n#EXTINF:4,\n0000.ts?sz=1&m8=x\n#EXTINF:4,\n0001.ts\n#EXT-X-ENDLIST\n',
    'http://example.test/a/index.m3u8',
  );
  assert.equal(media.type, 'media');
  assert.equal(media.segments.length, 2);
  assert.equal(media.segments[0], 'http://example.test/a/0000.ts?sz=1&m8=x');
});

test('rewriteHlsPlaylist routes segments and init map through the local proxy', () => {
  const text = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg0.ts?sz=1\n#EXT-X-ENDLIST\n';
  const rewritten = cinemaid.rewriteHlsPlaylist(text, 'http://cdn.test/v/a/index.m3u8');
  const lines = rewritten.split('\n');
  assert.match(lines[1], /^#EXT-X-MAP:URI="\/seg\//);
  assert.match(lines[3], /^\/seg\//);
  assert.equal(Buffer.from(lines[3].slice(5), 'base64url').toString(), 'http://cdn.test/v/a/seg0.ts?sz=1');
  const mapToken = /URI="\/seg\/([^"]+)"/.exec(lines[1])[1];
  assert.equal(Buffer.from(mapToken, 'base64url').toString(), 'http://cdn.test/v/a/init.mp4');
  assert.match(cinemaid.playerHtml('<script>', true), /&lt;script&gt;/);
});

test('downloadStream downloads and signs an MP4', async (t) => {
  const payload = Buffer.from('fake-mp4-payload');
  let seen = null;
  const { server, base } = await startServer((req, res) => {
    const url = verifySignature(req, res);
    if (!url) return;
    seen = { url, userAgent: req.headers['user-agent'] };
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': payload.length });
    res.end(payload);
  });
  t.after(() => stopServer(server));
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cinemaid-mp4-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'movie.mp4');
  const progress = [];
  const result = await cinemaid.downloadStream(
    { vod_url: `${base}/movie.mp4` },
    {
      info: { id: 7, vod_name: 'Smoke', type_pid: 1 },
      output,
      quiet: true,
      onProgress: (event) => progress.push(event),
    },
  );
  assert.equal(result.saved, output);
  assert.equal(result.type, 'mp4');
  assert.equal(result.bytes, payload.length);
  assert.deepEqual(await fsp.readFile(output), payload);
  assert.equal(seen.userAgent, 'Mozi');
  assert.ok(progress.length >= 2);
  assert.equal(progress.at(-1).dest, output);
  assert.equal(progress.at(-1).bytes, payload.length);
  assert.equal(progress.at(-1).percent, 100);
});

test('downloadStream downloads HLS segments in order with fresh signatures', async (t) => {
  const chunks = [Buffer.from('segment-one-'), Buffer.from('segment-two')];
  const requests = [];
  const { server, base } = await startServer((req, res) => {
    const url = verifySignature(req, res);
    if (!url) return;
    requests.push(url.pathname);
    if (url.pathname === '/hls/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(
        '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\nseg0.ts?sz=10&m8=aaa\n#EXTINF:4,\nseg1.ts?sz=20&m8=bbb\n#EXT-X-ENDLIST\n',
      );
      return;
    }
    const index = url.pathname.endsWith('seg0.ts') ? 0 : 1;
    res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': chunks[index].length });
    res.end(chunks[index]);
  });
  t.after(() => stopServer(server));
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cinemaid-hls-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'episode.ts');
  const progress = [];
  const result = await cinemaid.downloadStream(
    { vod_url: `${base}/hls/index.m3u8` },
    {
      info: { id: 8, vod_name: 'Series', type_pid: 2 },
      output,
      quiet: true,
      onProgress: (event) => progress.push(event),
    },
  );
  assert.equal(result.type, 'hls');
  assert.equal(result.segments, 2);
  assert.deepEqual(await fsp.readFile(output), Buffer.concat(chunks));
  assert.deepEqual(requests, ['/hls/index.m3u8', '/hls/seg0.ts', '/hls/seg1.ts']);
  assert.ok(progress.length >= 2);
  assert.equal(progress.at(-1).completed, 2);
  assert.equal(progress.at(-1).segments, 2);
  assert.equal(progress.at(-1).bytes, chunks[0].length + chunks[1].length);
  assert.equal(progress.at(-1).percent, 100);
});

test('downloadStream cancels an MP4 download and removes its partial file', async (t) => {
  const chunk = Buffer.alloc(64 * 1024, 7);
  const total = chunk.length * 200;
  const { server, base } = await startServer((req, res) => {
    const url = verifySignature(req, res);
    if (!url) return;
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': total });
    let sent = 0;
    const timer = setInterval(() => {
      if (res.destroyed || sent >= total) {
        clearInterval(timer);
        if (!res.destroyed) res.end();
        return;
      }
      res.write(chunk);
      sent += chunk.length;
    }, 5);
    res.on('close', () => clearInterval(timer));
  });
  t.after(() => stopServer(server));
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cinemaid-cancel-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'cancel.mp4');
  const controller = new AbortController();
  let events = 0;
  await assert.rejects(
    cinemaid.downloadStream(
      { vod_url: `${base}/movie.mp4` },
      {
        info: { id: 10, vod_name: 'Cancel', type_pid: 1 },
        output,
        quiet: true,
        signal: controller.signal,
        onProgress: () => {
          events += 1;
          if (events >= 2) controller.abort();
        },
      },
    ),
    (error) => error.name === 'AbortError',
  );
  assert.deepEqual(await fsp.readdir(dir), []);
});

test('startPlayerServer rewrites the playlist and proxies signed HLS segments', async (t) => {
  const payload = Buffer.from('proxied-segment');
  let seenRange = null;
  const { server, base } = await startServer((req, res) => {
    const url = verifySignature(req, res);
    if (!url) return;
    if (url.pathname === '/hls/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:4,\nseg0.ts?sz=1&m8=a\n#EXT-X-ENDLIST\n');
      return;
    }
    if (url.pathname === '/hls/seg0.ts') {
      seenRange = req.headers.range || null;
      const headers = { 'Content-Type': 'application/octet-stream', 'Content-Length': payload.length };
      if (req.headers.range) headers['Content-Range'] = `bytes 0-${payload.length - 1}/${payload.length}`;
      res.writeHead(req.headers.range ? 206 : 200, headers);
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => stopServer(server));
  const player = await cinemaid.startPlayerServer(
    { vod_url: `${base}/hls/index.m3u8` },
    { info: { id: 9, vod_name: 'Demo' }, port: 0 },
  );
  t.after(() => player.close());
  assert.match(player.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const page = await fetch(player.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Demo/);
  assert.equal((await fetch(new URL('/favicon.ico', player.url))).status, 204);
  const playlist = await (await fetch(new URL('/playlist.m3u8', player.url))).text();
  const segmentPath = playlist.split('\n').find((line) => line.startsWith('/seg/'));
  assert.ok(segmentPath);
  const segment = await fetch(new URL(segmentPath, player.url), { headers: { Range: 'bytes=0-4' } });
  assert.equal(segment.status, 206);
  assert.deepEqual(Buffer.from(await segment.arrayBuffer()), payload);
  assert.equal(seenRange, 'bytes=0-4');
});

test('startPlayerServer advances past an occupied port', async (t) => {
  const blocker = await startServer((req, res) => {
    res.writeHead(200);
    res.end('occupied');
  });
  t.after(() => stopServer(blocker.server));
  const blockedPort = blocker.server.address().port;
  const player = await cinemaid.startPlayerServer(
    { vod_url: 'http://127.0.0.1:9/not-fetched.mp4' },
    { info: { id: 11, vod_name: 'Port' }, port: blockedPort },
  );
  t.after(() => player.close());
  const actualPort = player.server.address().port;
  assert.notEqual(actualPort, blockedPort);
  assert.ok(actualPort > blockedPort);
  const page = await fetch(player.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Port/);
});

test('TUI layout measures ANSI, wide characters, and wraps with an ellipsis', () => {
  const layout = cinemaid.tuiLayout;
  assert.equal(layout.displayWidth('\x1b[31mAB\x1b[0m'), 2);
  assert.equal(layout.displayWidth('电影'), 4);
  assert.equal(layout.clipPlain('abcdefgh', 5), 'abcd…');
  assert.equal(layout.clipPlain('short', 10), 'short');
  const wrapped = layout.wrapText('satu dua tiga empat', 9, 2);
  assert.deepEqual(wrapped, ['satu dua', 'tiga…']);
  assert.deepEqual(layout.wrapText('pendek', 20, 2), ['pendek']);
});

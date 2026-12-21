'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const routes = new Map([
  ['/tests', ['tests/browser.html', 'text/html; charset=utf-8']],
  ['/time-tests', ['tests/time.html', 'text/html; charset=utf-8']],
  ['/lab-study-front/examTask/999001', ['tests/time-fixture.html', 'text/html; charset=utf-8']],
  ['/deepseek-tests', ['tests/deepseek.html', 'text/html; charset=utf-8']],
  ['/selection-demo', ['tests/selection-demo.html', 'text/html; charset=utf-8']],
  ['/lses-deepseek-selection.user.js', ['lses-deepseek-selection.user.js', 'text/javascript; charset=utf-8']],
  ['/lses-autoplay.user.js', ['lses-autoplay.user.js', 'text/javascript; charset=utf-8']],
  ['/lab-study-front/course', ['tests/course-fixture.html', 'text/html; charset=utf-8']],
  ['/lab-study-front/course/list/0', ['tests/course-fixture.html', 'text/html; charset=utf-8']],
  ['/lab-study-front/course/list/1', ['tests/course-fixture.html', 'text/html; charset=utf-8']],
  ['/lab-study-front/coursePlayer', ['tests/course-fixture.html', 'text/html; charset=utf-8']],
]);
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const route = url.pathname === '/lab-study-front/coursePlayer' && url.searchParams.get('fixture') === 'time'
    ? ['tests/time-fixture.html', 'text/html; charset=utf-8'] : routes.get(url.pathname);
  if (!route) { res.writeHead(404); res.end('Not found'); return; }
  res.setHeader('Content-Type', route[1]);
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(path.join(root, route[0])).pipe(res);
});
server.listen(0, '127.0.0.1', () => console.log(`PID ${process.pid} http://127.0.0.1:${server.address().port}/tests`));

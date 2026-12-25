import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

app.get('/', (_req, res) => {
  res.redirect(302, '/sadhana-japa/');
});

const staticOpts = {
  etag: true,
  setHeaders(res, filePath) {
    if (filePath.endsWith('sw.js')) {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
};

app.use('/sadhana-japa', express.static(path.join(__dirname, 'sadhana-japa'), staticOpts));
app.use('/disciple-course', express.static(path.join(__dirname, 'disciple-course'), staticOpts));
app.use('/shared', express.static(path.join(__dirname, 'shared'), staticOpts));

app.use((_req, res) => {
  res.redirect(302, '/sadhana-japa/');
});

app.listen(PORT, HOST, () => {
  console.log(`Sadhana Japa listening on http://localhost:${PORT}`);
});

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const DEFAULT_PREFERRED_PORTS = [47832, 47833, 47834, 0];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function isSafeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isAllowedAppNavigation(targetUrl, appOrigin) {
  if (typeof targetUrl !== 'string' || typeof appOrigin !== 'string' || !appOrigin) {
    return false;
  }
  try {
    const parsedTarget = new URL(targetUrl);
    const parsedApp = new URL(appOrigin);
    return parsedTarget.origin === parsedApp.origin;
  } catch {
    return false;
  }
}

function sanitizeConfiguredApiOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) {
    return '';
  }
  const trimmed = rawOrigin.trim().replace(/\/+$/, '');
  if (trimmed === 'MY_APP_URL') {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLoopbackHttp) {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

function resolveDistFilePath(resolvedDistDir, rawPathname) {
  if (typeof rawPathname !== 'string' || rawPathname.includes('\0')) {
    return null;
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (decodedPath.includes('\0')) {
    return null;
  }

  const relativePath = decodedPath.replace(/^\/+/, '');
  const candidate = relativePath
    ? path.resolve(resolvedDistDir, relativePath)
    : path.join(resolvedDistDir, 'index.html');

  if (
    candidate !== resolvedDistDir &&
    !candidate.startsWith(resolvedDistDir + path.sep)
  ) {
    return null;
  }
  return candidate;
}

function listenOnPort(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function startLocalStaticServer(distDir, options = {}) {
  const resolvedDistDir = path.resolve(distDir);
  const indexHtmlPath = path.join(resolvedDistDir, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`Packaged frontend index.html not found at ${indexHtmlPath}`);
  }

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400, {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('Bad Request');
      return;
    }

    if (parsedUrl.pathname.startsWith('/api/')) {
      res.writeHead(404, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(
        JSON.stringify({
          error:
            'Desktop static server does not host /api/* endpoints. Configure VITE_API_ORIGIN or SMARTBITZ_API_ORIGIN for online API requests.',
        })
      );
      return;
    }

    const candidatePath = resolveDistFilePath(resolvedDistDir, parsedUrl.pathname);
    if (!candidatePath) {
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end('Forbidden');
      return;
    }

    let fileToServe = null;
    try {
      const stat = fs.statSync(candidatePath);
      if (stat.isFile()) {
        fileToServe = candidatePath;
      }
    } catch {
      fileToServe = null;
    }

    if (!fileToServe) {
      const hasFileExtension = path.posix.basename(parsedUrl.pathname).includes('.');
      if (hasFileExtension) {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end('Not Found');
        return;
      }
      fileToServe = indexHtmlPath;
    }

    const mimeType = getMimeType(fileToServe);
    const isHtml = path.extname(fileToServe).toLowerCase() === '.html';

    res.writeHead(200, {
      'Content-Type': mimeType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': isHtml ? 'no-store' : 'public, max-age=31536000, immutable',
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(fileToServe);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        });
      }
      res.end('Internal Server Error');
    });
    stream.pipe(res);
  });

  const preferredPorts = Array.isArray(options.preferredPorts) && options.preferredPorts.length > 0
    ? options.preferredPorts
    : DEFAULT_PREFERRED_PORTS;

  let bound = false;
  let lastError = null;
  for (const port of preferredPorts) {
    try {
      await listenOnPort(server, port);
      bound = true;
      break;
    } catch (err) {
      lastError = err;
      if (err && err.code !== 'EADDRINUSE' && err.code !== 'EACCES') {
        throw err;
      }
    }
  }

  if (!bound) {
    throw lastError || new Error('Failed to bind local loopback server on 127.0.0.1');
  }

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : 0;
  const origin = `http://127.0.0.1:${actualPort}`;

  return {
    server,
    port: actualPort,
    origin,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

module.exports = {
  DEFAULT_PREFERRED_PORTS,
  isAllowedAppNavigation,
  isSafeExternalUrl,
  resolveDistFilePath,
  sanitizeConfiguredApiOrigin,
  startLocalStaticServer,
};

const os = require('os');

let cachedIp = null;
let cacheExpiresAt = 0;

function getLocalIpAddress() {
  const now = Date.now();
  if (cachedIp && now < cacheExpiresAt) {
    return cachedIp;
  }

  let interfaces;
  try {
    interfaces = os.networkInterfaces();
  } catch {
    return 'localhost';
  }

  const preferredNames = ['en0', 'en1', 'eth0', 'wlan0'];
  let linkLocalFallback = null;

  const scanInterfaces = (names) => {
    for (const name of names) {
      const entries = interfaces[name];
      if (!entries) continue;
      for (const iface of entries) {
        if (iface.family === 'IPv4' && !iface.internal) {
          if (!iface.address.startsWith('169.254.')) {
            return iface.address;
          }
          if (!linkLocalFallback) {
            linkLocalFallback = iface.address;
          }
        }
      }
    }
    return null;
  };

  const result =
    scanInterfaces(preferredNames) ||
    scanInterfaces(Object.keys(interfaces)) ||
    linkLocalFallback ||
    'localhost';

  cachedIp = result;
  cacheExpiresAt = now + 5000;
  return result;
}

module.exports = { getLocalIpAddress };

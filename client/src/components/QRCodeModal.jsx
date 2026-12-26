import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { X, Smartphone, Copy, Check, Edit2, Wifi, AlertCircle } from 'lucide-react';
import { copyToClipboard } from '../utils/clipboard';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';

export default function QRCodeModal({ isOpen, onClose, roomCode, serverIp, returnFocusRef }) {
  const canvasRef = useRef(null);
  const copyTimerRef = useRef(null);
  const cleanServerIp = serverIp && serverIp !== 'localhost' ? serverIp : null;
  const [copyStatus, setCopyStatus] = useState('idle'); // 'idle' | 'copied' | 'failed'
  const [detectedIp, setDetectedIp] = useState(cleanServerIp);
  const [customHost, setCustomHost] = useState('');
  const [isEditingHost, setIsEditingHost] = useState(false);
  const [qrError, setQrError] = useState(null);

  useEffect(() => {
    if (!isOpen) {
      setCopyStatus('idle');
      setQrError(null);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    }
  }, [isOpen]);

  // Lock background body scrolling while modal is open
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Sync serverIp from props if provided
  useEffect(() => {
    if (cleanServerIp) {
      setDetectedIp(cleanServerIp);
    }
  }, [cleanServerIp]);

  // Fallback: fetch /api/network-info if serverIp not provided in gameState
  useEffect(() => {
    if (isOpen && !detectedIp) {
      fetch('/api/network-info')
        .then((res) => res.json())
        .then((data) => {
          if (data?.localIp && data.localIp !== 'localhost') {
            setDetectedIp(data.localIp);
          }
        })
        .catch(() => {});
    }
  }, [isOpen, detectedIp]);

  // Close on Escape, trap focus inside modal, and restore focus on close
  const dialogRef = useModalFocusTrap(isOpen, onClose, returnFocusRef);

  // Determine the effective host for the QR code
  const hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
  const isLoopback = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'].includes(hostname);
  const effectivePort =
    typeof window !== 'undefined' && window.location.port ? `:${window.location.port}` : '';
  const protocol = typeof window !== 'undefined' ? window.location.protocol : 'http:';
  const basePath = typeof window !== 'undefined' ? window.location.pathname : '/';
  const trimmedCustomHost = customHost.trim();

  let fallbackJoinUrl = `${protocol}//localhost${effectivePort}${basePath}?room=${roomCode}`;
  try {
    const defaultHost = isLoopback
      ? detectedIp || (hostname === '0.0.0.0' ? 'localhost' : hostname)
      : hostname;
    const formattedDefaultHost =
      defaultHost.includes(':') && !defaultHost.startsWith('[')
        ? `[${defaultHost}]`
        : defaultHost;
    const fallbackUrlObj = new URL(`${protocol}//${formattedDefaultHost}${effectivePort}${basePath}`);
    fallbackUrlObj.searchParams.set('room', roomCode);
    fallbackJoinUrl = fallbackUrlObj.toString();
  } catch {
    // Keep simple localhost fallback above
  }

  let joinUrl = fallbackJoinUrl;
  let isInvalidCustomHost = false;
  try {
    if (trimmedCustomHost) {
      if (/^https?:\/\//i.test(trimmedCustomHost)) {
        const u = new URL(trimmedCustomHost);
        if (!u.hostname) {
          throw new Error('Incomplete URL');
        }
        u.searchParams.set('room', roomCode);
        joinUrl = u.toString();
      } else {
        const slashIndex = trimmedCustomHost.indexOf('/');
        const rawAuthority =
          slashIndex === -1 ? trimmedCustomHost : trimmedCustomHost.slice(0, slashIndex);
        const customPath =
          slashIndex === -1
            ? basePath
            : `/${trimmedCustomHost.slice(slashIndex + 1).replace(/^\/+/, '')}`;
        const isBareIpv6 =
          rawAuthority.includes(':') &&
          !rawAuthority.startsWith('[') &&
          (rawAuthority.match(/:/g) || []).length > 1;
        const normalizedAuthority = isBareIpv6 ? `[${rawAuthority}]` : rawAuthority;
        const hasPort =
          /^\[[^\]]+\]:\d+$/.test(normalizedAuthority) ||
          (!normalizedAuthority.startsWith('[') && /:\d+$/.test(normalizedAuthority));
        const hostOnly = normalizedAuthority.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
        const lowerHost = hostOnly.toLowerCase();
        const isLanOrLocal =
          lowerHost === 'localhost' ||
          /^\d{1,3}(\.\d{1,3}){3}$/.test(lowerHost) ||
          lowerHost.includes(':') ||
          /\.(local|lan|home|internal)$/i.test(lowerHost) ||
          !lowerHost.includes('.');
        const targetProtocol = isLanOrLocal || hasPort ? protocol : 'https:';
        const hostWithPort =
          hasPort || !isLanOrLocal ? normalizedAuthority : `${normalizedAuthority}${effectivePort}`;
        const u = new URL(`${targetProtocol}//${hostWithPort}${customPath || '/'}`);
        u.searchParams.set('room', roomCode);
        joinUrl = u.toString();
      }
    }
  } catch {
    isInvalidCustomHost = Boolean(trimmedCustomHost);
    joinUrl = fallbackJoinUrl;
  }

  // Render QR Code
  useEffect(() => {
    if (!isOpen || !canvasRef.current || !roomCode) return;
    const canvas = canvasRef.current;
    let cancelled = false;

    const clearCanvas = () => {
      try {
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
      } catch {
        // Ignore canvas clear errors
      }
    };

    try {
      QRCode.toCanvas(
        canvas,
        joinUrl,
        {
          width: 240,
          margin: 4,
          color: {
            dark: '#0f172a',
            light: '#ffffff'
          }
        },
        (err) => {
          if (cancelled) return;
          if (err) {
            clearCanvas();
            setQrError('Could not generate QR code — URL may be too long.');
            console.error('Error generating QR code:', err);
          } else {
            canvas.style.width = '';
            canvas.style.height = '';
            setQrError(null);
          }
        }
      );
      canvas.style.width = '';
      canvas.style.height = '';
    } catch (err) {
      if (!cancelled) {
        clearCanvas();
        setQrError('Could not generate QR code — URL may be too long.');
        console.error('Error generating QR code:', err);
      }
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, joinUrl, roomCode]);

  if (!isOpen) return null;

  const handleCopy = async () => {
    const ok = await copyToClipboard(joinUrl);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    setCopyStatus(ok ? 'copied' : 'failed');
    copyTimerRef.current = setTimeout(() => {
      setCopyStatus('idle');
      copyTimerRef.current = null;
    }, ok ? 2000 : 2500);
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 [@media(max-height:500px)]:p-2 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-modal-title"
        tabIndex={-1}
        className="relative w-full max-w-sm min-w-0 max-h-[92dvh] [@media(max-height:500px)]:max-h-[95dvh] flex flex-col overflow-y-auto [@media(min-width:640px)_and_(min-height:501px)]:overflow-clip bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl text-center focus:outline-none"
      >
        {/* Header */}
        <div className="flex-shrink-0 flex items-center justify-between gap-1.5 sm:gap-2 px-3 py-2.5 sm:px-5 sm:py-4 [@media(max-height:500px)]:py-2 border-b border-slate-800/80 min-w-0">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1 text-left">
            <div className="hidden sm:flex w-8 h-8 sm:w-10 sm:h-10 [@media(max-height:500px)]:w-7 [@media(max-height:500px)]:h-7 flex-shrink-0 rounded-xl bg-rose-500/10 border border-rose-500/20 items-center justify-center text-rose-400">
              <Smartphone className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 id="qr-modal-title" className="min-w-0 text-base sm:text-lg font-bold text-white leading-tight break-words">
                Scan to Join
              </h3>
              <p className="text-[11px] sm:text-xs text-slate-400 leading-tight break-words">
                Room <span className="font-mono font-bold text-rose-400">{roomCode}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR code modal"
            className="flex-shrink-0 p-1.5 sm:p-2 text-slate-400 hover:text-white rounded-full bg-slate-800/60 hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="[@media(min-width:640px)_and_(min-height:501px)]:flex-1 [@media(min-width:640px)_and_(min-height:501px)]:min-h-0 [@media(min-width:640px)_and_(min-height:501px)]:overflow-y-auto px-3 py-2.5 sm:px-6 sm:py-4 [@media(max-height:500px)]:py-2">
          <p className="text-xs text-slate-400 mb-2 sm:mb-3 [@media(max-height:500px)]:hidden">
            Point your phone camera at the QR code to join Room{' '}
            <span className="font-mono font-bold text-rose-400">{roomCode}</span>
          </p>

          {/* QR Code Canvas */}
          <div className="bg-white p-2 sm:p-3 [@media(max-height:500px)]:p-1.5 rounded-2xl shadow-inner inline-flex items-center justify-center max-w-full mx-auto mb-2 sm:mb-3 [@media(max-height:500px)]:mb-2">
            <canvas
              ref={canvasRef}
              className={`rounded-lg !w-[152px] min-[360px]:!w-[184px] sm:!w-[216px] [@media(max-height:500px)]:!w-[128px] max-w-full !h-auto ${
                qrError ? 'hidden' : 'block'
              }`}
            />
            {qrError && (
              <div role="alert" aria-live="assertive" className="w-[152px] min-[360px]:w-[184px] sm:w-[216px] [@media(max-height:500px)]:w-[128px] max-w-full py-6 px-3 flex flex-col items-center justify-center gap-2 text-rose-700">
                <AlertCircle className="w-7 h-7 flex-shrink-0" />
                <p className="text-xs font-semibold leading-snug">{qrError}</p>
              </div>
            )}
          </div>

          {/* Display the exact URL with local IP */}
          <div className="mb-2.5 sm:mb-4 [@media(max-height:500px)]:mb-2 p-2 sm:p-2.5 bg-slate-950/80 rounded-xl border border-slate-800/80 text-left">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 mb-1">
              <span className="flex items-center gap-1">
                <Wifi className="w-3 h-3 text-emerald-400 flex-shrink-0" />
                <span>Mobile Join URL</span>
              </span>
              <button
                type="button"
                onClick={() => setIsEditingHost(!isEditingHost)}
                className="min-h-[32px] px-2 -mr-1 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-slate-800/70 flex items-center gap-1 transition"
              >
                <Edit2 className="w-3 h-3 flex-shrink-0" />
                <span>{isEditingHost ? 'Close' : 'Change IP'}</span>
              </button>
            </div>

            {isEditingHost ? (
              <div className="mt-1">
                <label htmlFor="qr-custom-host" className="sr-only">
                  Custom host IP or URL
                </label>
                <input
                  id="qr-custom-host"
                  type="text"
                  maxLength={255}
                  aria-label="Custom host IP or URL"
                  placeholder={detectedIp || 'e.g. 192.168.1.50'}
                  value={customHost}
                  onChange={(e) => setCustomHost(e.target.value)}
                  className="w-full px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-base text-white placeholder-slate-400 focus:outline-none focus:border-rose-400 focus:ring-2 focus:ring-indigo-400 font-mono"
                />
                <p className="text-xs text-slate-300 mt-1">
                  Override host IP if you are using a different network adapter or tunnel.
                </p>
                {isInvalidCustomHost && (
                  <div
                    role="alert"
                    className="mt-1.5 flex items-center gap-1.5 p-2 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-200 text-xs font-medium"
                  >
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="min-w-0 break-words">Invalid host or URL — using default LAN URL instead.</span>
                  </div>
                )}
                <p className="text-[11px] font-mono text-slate-300 break-all mt-1.5 select-all">
                  {joinUrl}
                </p>
              </div>
            ) : (
              <p className="text-[11px] sm:text-xs font-mono font-semibold text-slate-200 break-all select-all">
                {joinUrl}
              </p>
            )}
          </div>

          {/* Copy Link Button */}
          <span className="sr-only" role={copyStatus === 'failed' ? 'alert' : 'status'} aria-live="polite">
            {copyStatus === 'copied'
              ? 'Join link copied to clipboard.'
              : copyStatus === 'failed'
              ? 'Failed to copy join link. Select the URL above to copy manually.'
              : ''}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className={`w-full py-2.5 sm:py-3 px-4 rounded-xl font-semibold text-sm flex flex-wrap items-center justify-center gap-2 text-center leading-tight border transition ${
              copyStatus === 'failed'
                ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
            }`}
          >
            {copyStatus === 'copied' ? (
              <>
                <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                <span className="min-w-0 max-w-full break-words text-emerald-400">Link Copied!</span>
              </>
            ) : copyStatus === 'failed' ? (
              <>
                <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                <span className="min-w-0 max-w-full break-words">Copy Failed — Select URL Above</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4 text-slate-400 flex-shrink-0" />
                <span className="min-w-0 max-w-full break-words">Copy Join Link</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

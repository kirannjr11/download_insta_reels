const os = require('os');
process.env.YTDL_DEBUG_PATH = process.env.YTDL_DEBUG_PATH || os.tmpdir();
const ytdl = require('@distube/ytdl-core');
const { execFile, spawnSync } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const YTDLP_RUNTIME = detectYtDlpRuntime();

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL is required' });

  try {
    if (isYouTube(url)) {
      if (isYouTubeShortsUrl(url)) return res.json(await handleYouTubeShorts(url));
      return res.json(await handleYouTubeVideo(url));
    } else if (isInstagram(url)) {
      return res.json(await handleInstagram(url));
    } else {
      return res.status(400).json({ error: 'Unsupported URL. Paste a YouTube or Instagram link.' });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

function isYouTube(url) {
  return /youtube\.com|youtu\.be/.test(url);
}

function isYouTubeShortsUrl(url) {
  return /youtube\.com\/shorts\//.test(url);
}

function isInstagram(url) {
  return /instagram\.com/.test(url);
}

function normalizeYouTubeUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (id) return `https://www.youtube.com/watch?v=${id}`;
    }
    if (u.pathname.includes('/shorts/')) {
      const parts = u.pathname.split('/shorts/');
      const id = (parts[1] || '').split('/')[0];
      if (id) return `https://www.youtube.com/watch?v=${id}`;
    }
    return url;
  } catch {
    return url;
  }
}

async function getYouTubeInfo(url) {
  const normalizedUrl = normalizeYouTubeUrl(url);

  try {
    return await ytdl.getInfo(normalizedUrl, { playerClients: ['IOS', 'ANDROID'] });
  } catch {
    return await ytdl.getInfo(normalizedUrl);
  }
}

async function getYouTubeInfoViaYtDlp(url) {
  if (!YTDLP_RUNTIME) return null;

  const normalizedUrl = normalizeYouTubeUrl(url);
  const args = [
    ...YTDLP_RUNTIME.baseArgs,
    '--no-playlist',
    '--no-warnings',
    '--skip-download',
    '--print-json',
    normalizedUrl,
  ];

  try {
    const { stdout } = await execFileAsync(YTDLP_RUNTIME.command, args, {
      maxBuffer: 1024 * 1024 * 20,
      windowsHide: true,
    });
    const raw = String(stdout || '').trim();
    if (!raw) return null;

    const line = raw.split(/\r?\n/).filter(Boolean).pop();
    return line ? JSON.parse(line) : null;
  } catch {
    return null;
  }
}

function sortYouTubeFormats(allFormats) {
  const sortByQuality = (a, b) => {
    const hDiff = (b.height || 0) - (a.height || 0);
    if (hDiff !== 0) return hDiff;
    return (b.bitrate || 0) - (a.bitrate || 0);
  };

  const progressive = (allFormats || [])
    .filter(f => f && f.url && f.hasVideo && f.hasAudio)
    .sort(sortByQuality);

  const videoOnly = (allFormats || [])
    .filter(f => f && f.url && f.hasVideo && !f.hasAudio)
    .sort(sortByQuality);
  return { progressive, videoOnly };
}

function mapFormatsToDownloads(formats, suffix = '') {
  const byQuality = new Map();
  for (const f of formats) {
    const container = String(f.container || '').toLowerCase();
    if (container && container !== 'mp4') continue;
    const base = f.qualityLabel || (f.height ? `${f.height}p` : 'Best');
    const label = suffix ? `${base} ${suffix}` : base;
    if (byQuality.has(label)) continue;
    byQuality.set(label, {
      quality: label,
      url: f.url,
      container: f.container || 'mp4',
      itag: f.itag,
    });
  }
  return Array.from(byQuality.values());
}

function mapYtDlpFormats(info) {
  const formats = Array.isArray(info?.formats) ? info.formats : [];

  const valid = formats.filter(f =>
    f &&
    f.url &&
    f.vcodec &&
    f.vcodec !== 'none' &&
    String(f.ext || '').toLowerCase() === 'mp4' &&
    Number.isFinite(Number(f.height)) &&
    String(f.protocol || '').startsWith('http')
  );

  const progressive = valid
    .filter(f => f.acodec && f.acodec !== 'none')
    .sort(sortYtDlpFormats);

  const videoOnly = valid
    .filter(f => !f.acodec || f.acodec === 'none')
    .sort(sortYtDlpFormats);

  const byLabel = new Map();
  for (const f of [...progressive, ...videoOnly]) {
    const base = f.format_note || (f.height ? `${f.height}p` : 'Best');
    const suffix = (!f.acodec || f.acodec === 'none') ? ' (video only)' : '';
    const label = `${base}${suffix}`;

    if (byLabel.has(label)) continue;
    byLabel.set(label, {
      quality: label,
      url: f.url,
      container: f.ext || 'mp4',
      itag: f.format_id,
    });

    if (byLabel.size >= 20) break;
  }

  return Array.from(byLabel.values());
}

function sortYtDlpFormats(a, b) {
  const h = (Number(b.height) || 0) - (Number(a.height) || 0);
  if (h !== 0) return h;
  const fps = (Number(b.fps) || 0) - (Number(a.fps) || 0);
  if (fps !== 0) return fps;
  return (Number(b.tbr) || 0) - (Number(a.tbr) || 0);
}

async function handleYouTubeVideo(url) {
  const ytdlpInfo = await getYouTubeInfoViaYtDlp(url);
  if (ytdlpInfo) {
    const downloads = mapYtDlpFormats(ytdlpInfo);
    if (downloads.length > 0) {
      return {
        type: 'youtube_video',
        videoId: ytdlpInfo.id,
        title: ytdlpInfo.title,
        thumbnail: ytdlpInfo.thumbnail || ytdlpInfo.thumbnails?.slice(-1)?.[0]?.url || '',
        downloads,
      };
    }
  }

  const info = await getYouTubeInfo(url);
  const { progressive, videoOnly } = sortYouTubeFormats(info.formats || []);

  const downloads = [
    ...mapFormatsToDownloads(progressive),
    ...mapFormatsToDownloads(videoOnly, '(video only)'),
  ].slice(0, 12);

  if (downloads.length === 0) {
    throw new Error('No downloadable formats found. YouTube may have restricted this video.');
  }

  return {
    type: 'youtube_video',
    videoId: info.videoDetails.videoId,
    title: info.videoDetails.title,
    thumbnail: info.videoDetails.thumbnails.slice(-1)[0].url,
    downloads,
  };
}

async function handleYouTubeShorts(url) {
  const ytdlpInfo = await getYouTubeInfoViaYtDlp(url);
  if (ytdlpInfo) {
    const downloads = mapYtDlpFormats(ytdlpInfo);
    if (downloads.length > 0) {
      return {
        type: 'youtube_shorts',
        videoId: ytdlpInfo.id,
        title: ytdlpInfo.title,
        thumbnail: ytdlpInfo.thumbnail || ytdlpInfo.thumbnails?.slice(-1)?.[0]?.url || '',
        downloads,
      };
    }
  }

  const info = await getYouTubeInfo(url);
  const { progressive, videoOnly } = sortYouTubeFormats(info.formats || []);

  // Shorts: list playable formats first, then high video-only options.
  const progressiveMp4 = progressive.filter(f => f.container === 'mp4');
  const videoOnlyMp4 = videoOnly.filter(f => f.container === 'mp4');
  const downloads = [
    ...mapFormatsToDownloads(progressiveMp4),
    ...mapFormatsToDownloads(progressive),
    ...mapFormatsToDownloads(videoOnlyMp4, '(video only)'),
    ...mapFormatsToDownloads(videoOnly, '(video only)'),
  ]
    .filter((v, i, arr) => arr.findIndex(x => x.quality === v.quality) === i)
    .slice(0, 12);

  if (downloads.length === 0) {
    throw new Error('No downloadable shorts formats found. YouTube may have restricted this video.');
  }

  return {
    type: 'youtube_shorts',
    videoId: info.videoDetails.videoId,
    title: info.videoDetails.title,
    thumbnail: info.videoDetails.thumbnails.slice(-1)[0].url,
    downloads,
  };
}

function shortcodeToMediaId(shortcode) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = BigInt(0);
  for (const ch of shortcode) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new Error('Invalid shortcode character');
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

function normalizeInstagramUrl(raw) {
  if (!raw) return raw;

  let cleaned = raw.trim();
  if (!/^https?:\/\//i.test(cleaned)) cleaned = `https://${cleaned}`;

  const shareMatch = cleaned.match(/instagram\.com\/share\/(reel|p|tv)\/([A-Za-z0-9._-]+)/i);
  if (shareMatch) {
    const type = shareMatch[1].toLowerCase();
    const token = shareMatch[2];
    return `https://www.instagram.com/${type}/${token}/`;
  }

  try {
    const u = new URL(cleaned);
    const p = u.pathname;
    const canonical = p.match(/\/(reel|p|tv)\/([A-Za-z0-9_-]+)/i);
    if (canonical) return `https://www.instagram.com/${canonical[1].toLowerCase()}/${canonical[2]}/`;
  } catch {}

  return cleaned;
}

function decodeEscaped(s) {
  return String(s || '').replace(/\\u0026/g, '&').replace(/\\u0025/g, '%').replace(/\\\//g, '/');
}

function createInstagramResult(videoUrl, thumbnail = '', title = 'Instagram Video') {
  if (!videoUrl || !/^https:\/\//.test(videoUrl)) return null;
  return {
    type: 'instagram',
    title,
    thumbnail: thumbnail || '',
    downloads: [{ quality: 'HD', url: decodeEscaped(videoUrl), container: 'mp4' }],
  };
}

async function handleInstagram(url) {
  const normalizedInput = normalizeInstagramUrl(url);
  const match = normalizedInput.match(/\/(p|reel|tv)\/([A-Za-z0-9_-]+)/);
  if (!match) throw new Error('Invalid Instagram URL. Use a link like instagram.com/reel/...');

  const shortcode = match[2];
  const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
  const ACCEPT_LANG = 'en-US,en;q=0.9';
  const UA_APP = 'Instagram 275.0.0.27.98 Android (33/13; 420dpi; 1080x2194; Google/Pixel 6; en_US; 458229258)';

  let sessionCookies = '';
  let lsdToken = 'AVqbxe3J_YA';
  let csrfToken = '';

  try {
    const initRes = await fetch('https://www.instagram.com/', {
      headers: { 'User-Agent': UA_DESKTOP, 'Accept': 'text/html,*/*;q=0.8', 'Accept-Language': ACCEPT_LANG },
    });
    const initHtml = await initRes.text();

    const lsdMatch = initHtml.match(/"LSD",\[\],\{"token":"([^"]+)"/) || initHtml.match(/\{"token":"([^"]+)","ttl":\d+\}/);
    if (lsdMatch) lsdToken = lsdMatch[1];

    const setCookies = initRes.headers.getSetCookie
      ? initRes.headers.getSetCookie()
      : (initRes.headers.get('set-cookie') || '').split(/,(?=\s*\w+=)/);

    const cookiePairs = setCookies.map(c => c.split(';')[0].trim()).filter(Boolean);
    sessionCookies = cookiePairs.join('; ');

    const csrfPair = cookiePairs.find(p => p.startsWith('csrftoken='));
    if (csrfPair) csrfToken = csrfPair.split('=')[1] || '';
  } catch {}

  function buildWebHeaders(extra = {}) {
    return {
      'User-Agent': UA_DESKTOP,
      'Accept-Language': ACCEPT_LANG,
      'X-IG-App-ID': '936619743392459',
      ...(lsdToken ? { 'X-FB-LSD': lsdToken } : {}),
      ...(csrfToken ? { 'X-CSRFToken': csrfToken } : {}),
      ...(sessionCookies ? { 'Cookie': sessionCookies } : {}),
      ...extra,
    };
  }

  const graphqlAttempts = [
    { endpoint: 'https://www.instagram.com/api/graphql', docId: '10015901848480474' },
    { endpoint: 'https://www.instagram.com/graphql/query', docId: '10015901848480474' },
    { endpoint: 'https://www.instagram.com/api/graphql', docId: '8845758582119845' },
    { endpoint: 'https://www.instagram.com/graphql/query', docId: '8845758582119845' },
  ];

  for (const attempt of graphqlAttempts) {
    try {
      const body = new URLSearchParams({
        variables: JSON.stringify({ shortcode }),
        doc_id: attempt.docId,
        lsd: lsdToken,
      });

      const graphqlRes = await fetch(attempt.endpoint, {
        method: 'POST',
        headers: buildWebHeaders({
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': '*/*',
          'X-ASBD-ID': '129477',
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Mode': 'cors',
          'Origin': 'https://www.instagram.com',
          'Referer': `https://www.instagram.com/reel/${shortcode}/`,
        }),
        body: body.toString(),
      });

      if (!graphqlRes.ok) continue;
      const data = await graphqlRes.json();
      const media = data?.data?.xdt_shortcode_media || data?.data?.shortcode_media;
      const result = createInstagramResult(
        media?.video_url || media?.video_versions?.[0]?.url,
        media?.thumbnail_src || media?.display_url || media?.thumbnail_url || '',
        media?.accessibility_caption || 'Instagram Video'
      );
      if (result) return result;
    } catch {}
  }

  try {
    const webInfoEndpoints = [
      `https://www.instagram.com/api/v1/media/${shortcode}/info/`,
      `https://i.instagram.com/api/v1/media/${shortcode}/info/`,
      `https://i.instagram.com/api/v1/media/${shortcodeToMediaId(shortcode)}/info/`,
    ];

    for (const endpoint of webInfoEndpoints) {
      const apiRes = await fetch(endpoint, {
        headers: buildWebHeaders({
          'User-Agent': endpoint.includes('i.instagram.com') ? UA_APP : UA_DESKTOP,
          'Accept': '*/*',
          'Referer': `https://www.instagram.com/reel/${shortcode}/`,
        }),
      });

      if (!apiRes.ok) continue;
      const ct = apiRes.headers.get('content-type') || '';
      if (!ct.includes('application/json')) continue;

      const data = await apiRes.json();
      const item = data?.items?.[0] || data?.data?.items?.[0] || data?.graphql?.shortcode_media;
      const result = createInstagramResult(
        item?.video_url || item?.video_versions?.[0]?.url,
        item?.thumbnail_url || item?.thumbnail_src || item?.display_url || item?.image_versions2?.candidates?.[0]?.url || '',
        'Instagram Video'
      );
      if (result) return result;
    }
  } catch {}

  const jsonHeaders = buildWebHeaders({
    'Accept': 'application/json,*/*;q=0.5',
    'X-Requested-With': 'XMLHttpRequest',
    'Referer': `https://www.instagram.com/reel/${shortcode}/`,
  });

  const htmlHeaders = buildWebHeaders({
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Upgrade-Insecure-Requests': '1',
  });

  const urlsToTry = [
    { url: `https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`, json: true },
    { url: `https://www.instagram.com/reel/${shortcode}/?__a=1&__d=dis`, json: true },
    { url: `https://www.instagram.com/reel/${shortcode}/embed/captioned/` },
    { url: `https://www.instagram.com/reel/${shortcode}/embed/` },
    { url: `https://www.instagram.com/p/${shortcode}/embed/captioned/` },
    { url: `https://www.instagram.com/p/${shortcode}/embed/` },
    { url: `https://www.instagram.com/reel/${shortcode}/` },
    { url: `https://www.instagram.com/p/${shortcode}/` },
  ];

  const videoPatterns = [
    /"video_url":"(https:[^"]+)"/,
    /"playable_url":"(https:[^"]+)"/,
    /"contentUrl":"(https:[^"]+)"/,
    /"videoUrl":"(https:[^"]+)"/,
    /src="(https:\/\/[^\"]+\.mp4[^\"]*)"/,
    /"url":"(https:\/\/[^\"]+\.mp4[^\"]*)"/,
    /video_url\\":\\"(https:[^"]+)\\"/,
    /"src":"(https:\/\/[^\"]+(cdninstagram|fbcdn\.net)[^\"]+)"/,
    /"video_versions":\[\{"type":\d+,"url":"(https:[^"]+)"/,
  ];

  const thumbPatterns = [
    /"display_url":"(https:[^"]+)"/,
    /"thumbnailUrl":"(https:[^"]+)"/,
    /thumbnail_src":"(https:[^"]+)"/,
    /"thumbnail_url":"(https:[^"]+)"/,
  ];

  for (const { url: fetchUrl, json } of urlsToTry) {
    let text;
    try {
      const response = await fetch(fetchUrl, { headers: json ? jsonHeaders : htmlHeaders });
      if (!response.ok) continue;
      text = await response.text();
    } catch {
      continue;
    }

    if (json) {
      try {
        const data = JSON.parse(text);
        const item = data?.items?.[0] || data?.graphql?.shortcode_media || data?.data?.xdt_shortcode_media;
        const result = createInstagramResult(
          item?.video_url || item?.video_versions?.[0]?.url,
          item?.thumbnail_url || item?.thumbnail_src || item?.display_url || item?.image_versions2?.candidates?.[0]?.url || '',
          'Instagram Video'
        );
        if (result) return result;
      } catch {}
      continue;
    }

    for (const pattern of videoPatterns) {
      const m = text.match(pattern);
      if (!m) continue;

      const videoUrl = decodeEscaped(m[1]);
      if (!videoUrl.startsWith('https://')) continue;

      let thumbnail = '';
      for (const tp of thumbPatterns) {
        const tm = text.match(tp);
        if (tm) {
          thumbnail = decodeEscaped(tm[1]);
          break;
        }
      }

      const result = createInstagramResult(videoUrl, thumbnail, 'Instagram Video');
      if (result) return result;
    }
  }

  if (process.env.INSTAGRAM_FALLBACK_ENDPOINT) {
    try {
      const fallbackRes = await fetch(process.env.INSTAGRAM_FALLBACK_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA_DESKTOP, 'Accept': 'application/json' },
        body: JSON.stringify({ url: normalizedInput, shortcode }),
      });
      if (fallbackRes.ok) {
        const fb = await fallbackRes.json();
        if (fb?.type === 'instagram' && Array.isArray(fb.downloads) && fb.downloads.length) return fb;
        const result = createInstagramResult(fb?.videoUrl, fb?.thumbnail || '', fb?.title || 'Instagram Video');
        if (result) return result;
      }
    } catch {}
  }

  throw new Error('Could not extract Instagram video right now. Instagram is blocking this request path. Try again later or configure INSTAGRAM_FALLBACK_ENDPOINT.');
}

function detectYtDlpRuntime() {
  if (isCommandAvailable('yt-dlp', ['--version'])) {
    return { command: 'yt-dlp', baseArgs: [] };
  }
  if (isCommandAvailable('python', ['-m', 'yt_dlp', '--version'])) {
    return { command: 'python', baseArgs: ['-m', 'yt_dlp'] };
  }
  return null;
}

function isCommandAvailable(command, args = ['--version']) {
  try {
    const r = spawnSync(command, args, { stdio: 'ignore' });
    return r && r.status === 0;
  } catch {
    return false;
  }
}

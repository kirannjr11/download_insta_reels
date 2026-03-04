const { Readable } = require('stream');
const { spawn, spawnSync } = require('child_process');
const os = require('os');
process.env.YTDL_DEBUG_PATH = process.env.YTDL_DEBUG_PATH || os.tmpdir();
const ytdl = require('@distube/ytdl-core');

const HAS_FFMPEG = isCommandAvailable('ffmpeg', ['-version']);
const HAS_YTDLP = isCommandAvailable('yt-dlp', ['--version']);
const HAS_PY_YTDLP = isCommandAvailable('python', ['-m', 'yt_dlp', '--version']);

// Proxy a YouTube CDN video URL through our server so the browser receives
// Content-Disposition: attachment and saves the file instead of playing it.
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).end();

  const { videoUrl, ytVideoId, ytItag } = req.query;
  if (ytVideoId && ytItag) {
    return handleYouTubeMerged(req, res, ytVideoId, ytItag);
  }

  if (!videoUrl) return res.status(400).json({ error: 'Missing videoUrl' });

  // Only allow known video CDN domains
  const isYouTubeCdn   = videoUrl && videoUrl.includes('googlevideo.com');
  const isInstagramCdn = videoUrl && (videoUrl.includes('cdninstagram.com') || videoUrl.includes('fbcdn.net'));
  if (!isYouTubeCdn && !isInstagramCdn) {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  const referer = isInstagramCdn ? 'https://www.instagram.com/' : 'https://www.youtube.com/';

  try {
    const upstream = await fetch(videoUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': '*/*',
        'Accept-Encoding': 'identity',
        'Referer': referer,
        ...(req.headers.range ? { 'Range': req.headers.range } : {}),
      },
    });

    if (!upstream.ok) {
      // Fallback for expired/blocked YouTube signed URLs.
      if (isYouTubeCdn && upstream.status === 403 && ytVideoId && ytItag) {
        try {
          const watchUrl = `https://www.youtube.com/watch?v=${ytVideoId}`;
          const info = await ytdl.getInfo(watchUrl, { playerClients: ['IOS', 'ANDROID'] });
          const selected = (info.formats || []).find(f => String(f.itag) === String(ytItag));
          const mime = selected?.mimeType || '';
          const isWebm = mime.includes('webm') || selected?.container === 'webm';
          const ytStream = ytdl(watchUrl, {
            quality: Number(ytItag),
            playerClients: ['IOS', 'ANDROID'],
          });
          res.setHeader('Content-Disposition', `attachment; filename="video.${isWebm ? 'webm' : 'mp4'}"`);
          res.setHeader('Content-Type', isWebm ? 'video/webm' : 'video/mp4');
          ytStream.on('error', () => {
            if (!res.headersSent) res.status(502).json({ error: 'YouTube fallback stream failed' });
          });
          ytStream.pipe(res);
          return;
        } catch {}
      }
      console.error('[stream.js] CDN returned', upstream.status);
      return res.status(upstream.status).json({ error: `Upstream CDN error (${upstream.status})` });
    }

    const upstreamType = upstream.headers.get('content-type') || '';
    const contentType = upstreamType.includes('video/') ? upstreamType : 'application/octet-stream';
    const fileExt = upstreamType.includes('webm') ? 'webm' : 'mp4';
    res.setHeader('Content-Disposition', `attachment; filename="video.${fileExt}"`);
    res.setHeader('Content-Type', contentType);

    const acceptRanges = upstream.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    if (!upstream.body) {
      return res.status(502).json({ error: 'No upstream body' });
    }

    if (upstream.status === 206) res.status(206);
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (err) {
    console.error('[stream.js]', err.message);
    return res.status(500).json({ error: 'Failed to stream media' });
  }
};

async function handleYouTubeMerged(req, res, ytVideoId, ytItag) {
  try {
    const watchUrl = `https://www.youtube.com/watch?v=${ytVideoId}`;

    // Fast/high-quality path: yt-dlp (if installed).
    if (HAS_YTDLP || HAS_PY_YTDLP) {
      const cmd = HAS_YTDLP ? 'yt-dlp' : 'python';
      const baseArgs = HAS_YTDLP ? [] : ['-m', 'yt_dlp'];
      const format = HAS_FFMPEG
        ? `${ytItag}+bestaudio/${ytItag}/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best`
        : `${ytItag}[ext=mp4][acodec!=none]/best[ext=mp4][height<=720][acodec!=none]/best[ext=mp4]`;
      const args = [
        ...baseArgs,
        '--no-playlist',
        '-f', format,
        ...(HAS_FFMPEG ? ['--merge-output-format', 'mp4'] : []),
        '-o', '-',
        watchUrl,
      ];

      const dl = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let errOut = '';
      dl.stderr.on('data', d => { errOut += d.toString(); });

      res.setHeader('Content-Disposition', 'attachment; filename="video.mp4"');
      res.setHeader('Content-Type', 'video/mp4');
      dl.stdout.pipe(res);

      dl.on('error', () => {
        // Fall through to Node/ytdl fallback below by closing response stream first if needed.
        if (!res.headersSent) res.status(500).json({ error: 'yt-dlp process failed to start' });
      });

      dl.on('close', code => {
        if (code !== 0 && !res.headersSent) {
          res.status(502).json({ error: errOut || `yt-dlp failed with code ${code}` });
        }
      });
      return;
    }

    let info;
    try {
      info = await ytdl.getInfo(watchUrl, { playerClients: ['IOS', 'ANDROID'] });
    } catch {
      info = await ytdl.getInfo(watchUrl);
    }

    const all = info.formats || [];
    const selectedVideo = all.find(f => String(f.itag) === String(ytItag) && f.hasVideo);
    if (!selectedVideo) return res.status(404).json({ error: 'Selected video format not found' });
    const bestProgressive = all
      .filter(f => f.hasVideo && f.hasAudio && f.container === 'mp4')
      .sort((a, b) => (b.height || 0) - (a.height || 0))[0];

    const bestAudio = all
      .filter(f => f.hasAudio && !f.hasVideo && f.audioBitrate)
      .sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];

    // If selected format already includes audio, stream directly.
    if (selectedVideo.hasAudio || !bestAudio) {
      const direct = ytdl.downloadFromInfo(info, { quality: Number(selectedVideo.itag) });
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', 'attachment; filename="video.mp4"');
      direct.on('error', () => {
        if (!res.headersSent) res.status(502).json({ error: 'YouTube direct stream failed' });
      });
      return direct.pipe(res);
    }

    const videoStream = ytdl.downloadFromInfo(info, { quality: Number(selectedVideo.itag) });
    const audioStream = ytdl.downloadFromInfo(info, { quality: Number(bestAudio.itag) });

    // Merge selected video + best audio into single MP4.
    if (!HAS_FFMPEG) {
      if (bestProgressive) {
        const fallback = ytdl.downloadFromInfo(info, { quality: Number(bestProgressive.itag) });
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', 'attachment; filename="video.mp4"');
        fallback.on('error', () => {
          if (!res.headersSent) res.status(502).json({ error: 'Progressive fallback stream failed' });
        });
        return fallback.pipe(res);
      }
      return res.status(500).json({ error: 'ffmpeg is required for HD merged download on this server' });
    }

    const ff = spawn('ffmpeg', [
      '-loglevel', 'error',
      '-i', 'pipe:3',
      '-i', 'pipe:4',
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-movflags', '+faststart',
      '-f', 'mp4',
      'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });

    let ffErr = '';
    ff.stderr.on('data', d => { ffErr += d.toString(); });

    videoStream.pipe(ff.stdio[3]);
    audioStream.pipe(ff.stdio[4]);

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', 'attachment; filename="video.mp4"');
    ff.stdout.pipe(res);

    ff.on('error', () => {
      if (res.headersSent) return;
      if (bestProgressive) {
        const fallback = ytdl.downloadFromInfo(info, { quality: Number(bestProgressive.itag) });
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', 'attachment; filename="video.mp4"');
        fallback.pipe(res);
        return;
      }
      res.status(500).json({ error: 'ffmpeg is not installed on the server. Install ffmpeg to enable HD merge.' });
    });

    ff.on('close', code => {
      if (code !== 0 && !res.headersSent) {
        if (bestProgressive) {
          const fallback = ytdl.downloadFromInfo(info, { quality: Number(bestProgressive.itag) });
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('Content-Disposition', 'attachment; filename="video.mp4"');
          fallback.pipe(res);
          return;
        }
        res.status(502).json({ error: ffErr || `ffmpeg failed with code ${code}` });
      }
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'YouTube merge failed' });
  }
}

function isCommandAvailable(command, args = ['--version']) {
  try {
    const r = spawnSync(command, args, { stdio: 'ignore' });
    return r && r.status === 0;
  } catch {
    return false;
  }
}

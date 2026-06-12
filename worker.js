// ==========================================
// BUNNY PROXY WORKER
// Deploy as: bunny-proxy (workers.dev URL)
// Required secret: BUNNY_API_KEY
//
// wrangler.toml:
//   name = "bunny-proxy"
//   main = "bunny-proxy-worker.js"
//   compatibility_date = "2024-01-01"
//   [vars]
//   BUNNY_LIBRARY_ID = "681383"
//
// Routes:
//   GET /videos?page=1&per_page=20   -> paginated video list
//   GET /health                      -> liveness check
//
// CORS: allows declassx.com and workers.dev origins only
// ==========================================

const BUNNY_API_BASE   = 'https://video.bunnycdn.com';
const BUNNY_LIBRARY_ID = '681383';
const BUNNY_CDN_HOST   = 'vz-b9a17e1b-f80.b-cdn.net';

const ALLOWED_ORIGINS = [
    'https://declassx.com',
    'https://xvault.declassx.com',
    'https://jfk.declassx.com',
    'https://uap.declassx.com',
    'https://mkultra.declassx.com',
    'https://zodiac.declassx.com',
];

function corsHeaders(origin) {
    // Allow any workers.dev origin for testing, locked origins for prod
    const allowed = ALLOWED_ORIGINS.includes(origin) || (origin && origin.endsWith('.workers.dev'))
        ? origin
        : ALLOWED_ORIGINS[0];
    return {
        'Access-Control-Allow-Origin':  allowed,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age':       '86400',
    };
}

function json(data, status = 200, origin = '') {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json',
            ...corsHeaders(origin),
        },
    });
}

// Map Bunny video object to a clean feed item
// Status codes: 0=queued,1=processing,2=encoding,3=finished,4=failed,5=error
function mapVideo(v) {
    const ready = v.status === 3;
    // Bunny exposes MP4 renditions as play_{res}.mp4 once that rendition finishes.
    // availableResolutions is a CSV like "240p,360p,480p,720p". Pick the best <=720p.
    const resList = (v.availableResolutions || '').split(',').map(s => s.trim()).filter(Boolean);
    const preferred = ['720p', '480p', '360p', '240p'];
    const pick = preferred.find(r => resList.includes(r)) || (resList.length ? resList[resList.length - 1] : null);
    const mp4Url = pick ? `https://${BUNNY_CDN_HOST}/${v.guid}/play_${pick}.mp4` : null;

    return {
        video_id:         v.guid,
        title:            v.title || '',
        duration_seconds: v.length || null,
        hls_manifest_url: ready ? `https://${BUNNY_CDN_HOST}/${v.guid}/playlist.m3u8` : null,
        mp4_url:          mp4Url,
        thumbnail_url:    v.thumbnailFileName
            ? `https://${BUNNY_CDN_HOST}/${v.guid}/${v.thumbnailFileName}`
            : null,
        encoding_status:  ready ? 'completed' : (mp4Url ? 'partial' : 'processing'),
        views:            v.views || 0,
    };
}

export default {
    async fetch(request, env) {
        const url    = new URL(request.url);
        const origin = request.headers.get('Origin') || '';

        // Preflight
        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: corsHeaders(origin) });
        }

        if (request.method !== 'GET') {
            return json({ error: 'Method not allowed' }, 405, origin);
        }

        // Health check
        if (url.pathname === '/health') {
            return json({ ok: true }, 200, origin);
        }

        // Video list
        if (url.pathname === '/videos') {
            const page    = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10));
            const perPage = Math.min(50, Math.max(1, parseInt(url.searchParams.get('per_page') || '20', 10)));

            const bunnyUrl = `${BUNNY_API_BASE}/library/${BUNNY_LIBRARY_ID}/videos` +
                `?page=${page}&itemsPerPage=${perPage}&orderBy=date`;

            let bunnyRes;
            try {
                bunnyRes = await fetch(bunnyUrl, {
                    headers: { AccessKey: env.BUNNY_API_KEY },
                });
            } catch (e) {
                return json({ error: 'Bunny API unreachable', detail: e.message }, 502, origin);
            }

            if (!bunnyRes.ok) {
                const body = await bunnyRes.text();
                return json({ error: 'Bunny API error', status: bunnyRes.status, detail: body }, 502, origin);
            }

            const data  = await bunnyRes.json();
            const items = (data.items || []).map(mapVideo);

            return json({
                items,
                total_items:  data.totalItems  || items.length,
                current_page: data.currentPage || page,
                per_page:     perPage,
                has_more:     items.length === perPage,
            }, 200, origin);
        }

        return json({ error: 'Not found' }, 404, origin);
    }
};

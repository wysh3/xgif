const instagram = 'https://www.instagram.com';
const shortcodeAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const query = 'PolarisLoggedOutDesktopWWWPostRootContentQuery';
const userAgent = 'xgif/0.1';
const unavailable = 'Instagram did not provide a public video for this link. Use Open file if you have the clip.';
const retry = 'Could not reach Instagram. Try again or use a local video.';

function mediaId(shortcode) {
  let id = 0n;
  for (const character of shortcode) {
    id = id * 64n + BigInt(shortcodeAlphabet.indexOf(character));
  }
  return id.toString();
}

function isInstagramMp4(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (url.hostname.endsWith('.cdninstagram.com') || url.hostname.endsWith('.fbcdn.net')) &&
      url.pathname.endsWith('.mp4');
  } catch {
    return false;
  }
}

export async function resolveInstagram(post, fetchUpstream, respond) {
  const signal = AbortSignal.timeout(8000);
  const pageUrl = new URL(`/${post.kind}/${post.id}/`, instagram);
  try {
    const page = await fetchUpstream(pageUrl, {
      redirect: 'manual',
      signal,
      headers: { Accept: 'text/html', 'User-Agent': userAgent },
    });
    if ([301, 302, 303, 307, 308, 404, 410].includes(page.status)) {
      return respond({ error: unavailable }, 404);
    }
    if (!page.ok) return respond({ error: retry }, 503);

    // Instagram's logged-out post page supplies the token for its public media query.
    const html = await page.text();
    const token = html.match(/\["LSD",\[\],\{"token":"([\w-]+)"/)?.[1];
    if (!token) return respond({ error: unavailable }, 404);
    const response = await fetchUpstream(new URL('/api/graphql', instagram), {
      method: 'POST',
      redirect: 'manual',
      signal,
      headers: { 'User-Agent': userAgent, 'X-FB-LSD': token },
      body: new URLSearchParams({
        lsd: token,
        fb_api_caller_class: 'RelayModern',
        fb_api_req_friendly_name: query,
        server_timestamps: 'true',
        doc_id: '27130156389949648',
        variables: JSON.stringify({ media_id: mediaId(post.id) }),
      }),
    });
    if (!response.ok) return respond({ error: retry }, 503);
    const data = await response.json();
    const result = data?.data?.xig_polaris_media;
    if (result?.code !== post.id) return respond({ error: unavailable }, 404);
    const media = result.if_not_gated_logged_out;
    if (!media && result.gating_ruling?.title === 'Age-restricted content') {
      return respond({ error: 'Instagram age-restricts this video. Use Open file if you have a copy.' }, 403);
    }
    const items = Array.isArray(media?.carousel_media) ? media.carousel_media : [media];
    const videos = items.flatMap((item, offset) => {
      const versions = item?.video_versions;
      const video = Array.isArray(versions) && versions.find(variant => isInstagramMp4(variant?.url));
      return video ? [{ index: offset + 1, url: video.url }] : [];
    });
    if (!videos.length) return respond({ error: unavailable }, 404);
    return respond({ id: post.id, videos }, 200);
  } catch (error) {
    console.error('Instagram media request failed:', error.name, error.message);
    return respond({ error: retry }, 503);
  }
}

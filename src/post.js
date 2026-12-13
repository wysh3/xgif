const postHosts = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const postPath = /^\/(?:[\w]{1,15}|i\/web)\/status\/([1-9]\d{0,19})(?:\/(photo|video)\/([1-9]\d?))?\/?$/;
const instagramHosts = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);
const instagramPath = /^\/(?:[\w.]{1,30}\/)?(p|reels?|tv)\/([A-Za-z0-9_-]{1,16})\/?$/;

export function parsePost(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) {
      return null;
    }
    if (instagramHosts.has(url.hostname)) {
      const match = url.pathname.match(instagramPath);
      if (!match) return null;
      const [, kind, id] = match;
      return { platform: 'Instagram', id, kind: kind === 'reels' ? 'reel' : kind };
    }
    if (!postHosts.has(url.hostname)) return null;
    const match = url.pathname.match(postPath);
    if (!match) return null;
    const [, id, attachment, position] = match;
    return { platform: 'X', id, index: attachment === 'video' ? Number(position) : undefined };
  } catch {
    return null;
  }
}

export function isInstagramMp4(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (url.hostname.endsWith('.cdninstagram.com') || url.hostname.endsWith('.fbcdn.net')) &&
      url.pathname.endsWith('.mp4');
  } catch {
    return false;
  }
}

export function pastedPost(text) {
  return text.match(/https:\/\/[^\s<>()\[\]"']+/ig)
    ?.map(link => link.replace(/[.,;!?]+$/, ''))
    .find(link => parsePost(link) || isInstagramMp4(link));
}

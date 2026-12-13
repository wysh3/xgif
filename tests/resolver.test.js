import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pastedPost } from '../src/post.js';
import { handleRequest } from '../worker/index.js';

const origin = 'https://wysh3.github.io';
const env = { ALLOWED_ORIGIN: origin };
const cdn = 'https://video.twimg.com/example.mp4';
const post = 'https://x.com/DadSFW/status/2125410973532266600/video/1';
const request = (url, headers = {}) => new Request(
  'https://xgif.example/api/resolve?' + new URLSearchParams({ url }),
  { headers },
);

test('resolves a public video through X embeds and returns only trusted MP4s', async () => {
  const result = await handleRequest(request(post, { Origin: origin }), env, async (upstream) => {
    assert.equal(upstream.hostname, 'cdn.syndication.twimg.com');
    assert.equal(upstream.searchParams.get('id'), '2125410973532266600');
    assert.ok(upstream.searchParams.get('token'));
    return Response.json({ mediaDetails: [{
      type: 'video',
      video_info: { variants: [
        { content_type: 'video/mp4', bitrate: 40000, url: cdn },
        { content_type: 'video/mp4', bitrate: 30000, url: 'https://example.com/a.mp4' },
      ] },
    }] });
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), origin);
  assert.deepEqual(await result.json(), { id: '2125410973532266600', videos: [{ index: 1, url: cdn }] });
});

test('rejects URLs outside the supported post path before making a request', async () => {
  for (const url of ['https://example.com/i/status/123', 'https://x.com/DadSFW', 'http://x.com/i/status/123']) {
    const result = await handleRequest(request(url), env, () => assert.fail('unexpected upstream request'));
    assert.equal(result.status, 400);
  }
});

test('normalizes an /i/status link and reports unavailable media', async () => {
  const result = await handleRequest(request('https://x.com/i/status/2122936075857666221'), env,
    async () => Response.json({ mediaDetails: [{ type: 'photo' }] }));
  assert.equal(result.status, 404);
});

test('reports upstream throttling as a retryable failure', async () => {
  const result = await handleRequest(request(post), env, async () => new Response(null, { status: 429 }));
  assert.equal(result.status, 503);
});

test('photo links resolve the post video while video links keep their attachment index', async () => {
  const base = 'https://x.com/d0llxzp/status/2126393623139004686';
  const video = url => ({ type: 'animated_gif', video_info: { variants: [{ content_type: 'video/mp4', url }] } });
  const second = 'https://video.twimg.com/second.mp4';
  const fetchEmbed = async upstream => {
    assert.equal(upstream.searchParams.get('id'), '2126393623139004686');
    return Response.json({ mediaDetails: [video(cdn), video(second)] });
  };

  for (const suffix of ['/', '/photo/1', '/photo/2/?s=20']) {
    const result = await handleRequest(request(base + suffix), env, fetchEmbed);
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).videos, [{ index: 1, url: cdn }, { index: 2, url: second }]);
  }
  const selected = await handleRequest(request(base + '/video/2'), env, fetchEmbed);
  assert.deepEqual((await selected.json()).videos, [{ index: 2, url: second }]);
});

test('extracts supported X links from plain text and Markdown paste', () => {
  const photo = 'https://x.com/d0llxzp/status/2126393623139004686/photo/1';
  const legacy = 'https://mobile.twitter.com/i/web/status/2122936075857666221?s=20';
  assert.equal(pastedPost(photo), photo);
  assert.equal(pastedPost(`Try [this link](${photo}).`), photo);
  assert.equal(pastedPost(`Watch ${legacy}`), legacy);
  assert.equal(pastedPost('https://x.com@evil.example/i/status/123'), undefined);
});

test('explains when an X post is unavailable through public embeds', async () => {
  const result = await handleRequest(request('https://x.com/i/status/1755741549785493537'), env,
    async () => Response.json({ __typename: 'TweetTombstone', tombstone: {} }));
  assert.equal(result.status, 404);
  assert.match((await result.json()).error, /public embeds/);
});

test('pastes and resolves an Instagram Reel without forwarding tracking parameters', async () => {
  const reel = 'https://www.instagram.com/reel/DeRF586OsdH/?utm_source=ig_web_copy_link&fqnt=NTc4MTIwNjQ2YQ==';
  const video = 'https://scontent.cdninstagram.com/v/clip.mp4?signature=example';
  assert.equal(pastedPost(`Watch [this Reel](${reel})`), reel);
  let calls = 0;
  const result = await handleRequest(request(reel, { Origin: origin }), env, async (upstream, options) => {
    assert.equal(upstream.origin, 'https://www.instagram.com');
    assert.equal(options.redirect, 'manual');
    if (++calls === 1) {
      assert.equal(upstream.href, 'https://www.instagram.com/reel/DeRF586OsdH/');
      return new Response('<script type="application/json">["LSD",[],{"token":"example"}]</script>');
    }
    assert.equal(upstream.pathname, '/api/graphql');
    assert.equal(options.method, 'POST');
    assert.equal(options.body.get('lsd'), 'example');
    assert.deepEqual(JSON.parse(options.body.get('variables')), { media_id: '4004007516353251143' });
    return Response.json({ data: { xig_polaris_media: {
      code: 'DeRF586OsdH',
      if_not_gated_logged_out: { video_versions: [
        { url: 'https://cdninstagram.com.example/clip.mp4' },
        { url: video },
      ] },
    } } });
  });
  assert.equal(calls, 2);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), origin);
  assert.deepEqual(await result.json(), { id: 'DeRF586OsdH', videos: [{ index: 1, url: video }] });
});

test('keeps Instagram carousel video positions and skips photos', async () => {
  const url = 'https://instagram.com/p/Example_1/';
  const video = 'https://scontent.cdninstagram.com/video.mp4';
  const result = await handleRequest(request(url), env, async upstream => {
    if (upstream.pathname !== '/api/graphql') return new Response('["LSD",[],{"token":"example"}]');
    return Response.json({ data: { xig_polaris_media: {
      code: 'Example_1',
      if_not_gated_logged_out: { carousel_media: [{ media_type: 1 }, { video_versions: [{ url: video }] }] },
    } } });
  });
  assert.deepEqual((await result.json()).videos, [{ index: 2, url: video }]);
});

test('rejects Instagram profiles and reports unavailable public Reels', async () => {
  const profile = await handleRequest(request('https://www.instagram.com/example/'), env,
    () => assert.fail('unexpected upstream request'));
  assert.equal(profile.status, 400);
  const unavailable = await handleRequest(request('https://www.instagram.com/reel/Example/'), env,
    async () => Response.redirect('https://www.instagram.com/accounts/login/'));
  assert.equal(unavailable.status, 404);
  assert.match((await unavailable.json()).error, /public video/);
});

test('explains when Instagram age-restricts a Reel for signed-out viewers', async () => {
  const result = await handleRequest(request('https://www.instagram.com/reel/DeWOGmyONDC/'), env, async upstream => {
    if (upstream.pathname !== '/api/graphql') return new Response('["LSD",[],{"token":"example"}]');
    return Response.json({ data: { xig_polaris_media: {
      code: 'DeWOGmyONDC',
      if_not_gated_logged_out: null,
      gating_ruling: { title: 'Age-restricted content' },
    } } });
  });
  assert.equal(result.status, 403);
  assert.match((await result.json()).error, /direct Instagram MP4/);
});

test('extracts signed Instagram MP4 links without sending them to the resolver', async () => {
  const url = `https://scontent.cdninstagram.com/video.mp4?signature=${'a'.repeat(600)}&oe=example`;
  assert.equal(pastedPost(`Copy [the MP4](${url})`), url);
  assert.equal(pastedPost('https://scontent.cdninstagram.com.example/video.mp4'), undefined);
  assert.equal(pastedPost('https://scontent.cdninstagram.com/preview.jpg'), undefined);
  const result = await handleRequest(request(url), env, () => assert.fail('unexpected upstream request'));
  assert.equal(result.status, 400);
});

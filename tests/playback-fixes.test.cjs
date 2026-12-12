'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {runtime} = require('./runtime.cjs');

const signed = '?sig=a%2Bb%2Fc%3D&loc=ru&lang=a+b';
const files = [1080, 720].map(q => ({
  quality: q + 'p',
  urls: {
    http: 'https://cdn.example/' + q + '.mp4' + signed,
    hls4: 'https://cdn.example/' + q + '/master.m3u8' + signed,
    hls2: 'https://cdn.example/' + q + '/video.m3u8' + signed
  }
}));
const ru = {index: 2, lang: 'rus', author: {title: 'Studio'}, codec: 'AAC'};
const en = {index: 1, lang: 'eng'};

function show({platform = 'apple_tv', player = 'inner', format = 'auto', season = 1,
  episodes = [{number: 1}, {number: 2}], saved = {}, proxy = false} = {}) {
  const rt = runtime({platform, storage: {player, kp_token: 'fixture', kp_format: format, kp_subtitles_enabled: true}});
  rt.api.setProxy(proxy);
  const object = {movie: {id: 111, name: 'Show', original_title: 'Show'}};
  const component = new rt.api.component(object);
  component.activity = {loader() {}, toggle() {}};
  const source = new rt.api.kpapi(component, object);
  source.extendChoice(saved);
  source.find(22);
  rt.requests.at(-1).ok({item: {id: 22, title: 'Show',
    seasons: [{number: season, episodes: episodes.map(ep => ({files, ...ep}))}]}});
  return rt;
}

for (const format of ['http', 'hls2']) test(format + ': player owns downloads on Tizen', () => {
  const rt = show({platform: 'tizen', player: 'tizen', format});
  rt.rows[0].trigger('hover:enter');
  assert.equal(rt.internal[0].url, files[0].urls[format]);
  assert.equal(rt.mediaRequests.length, 0);
});

test('building a playlist keeps the selected audio track and watched voice on the clicked episode', () => {
  const rt = show({episodes: [
    {number: 1, audios: [ru, en]}, {number: 2, audios: [en, ru]}, {number: 3, audios: []}
  ]});
  rt.rows[0].trigger('hover:enter');
  assert.equal(rt.api.getPendingVoice().idx, 0);
  assert.equal(rt.storage.kp_episode_voice[rt.rows[0].data('kp-card').element.timeline_hash], 'rus||Studio|AAC|2');
  rt.rows[1].trigger('hover:enter');
  assert.equal(rt.api.getPendingVoice().idx, 1);
  rt.rows[2].trigger('hover:enter');
  assert.equal(rt.api.getPendingVoice(), null);
});

test('Tizen proxy and audio menu follow a reordered dub, prioritizing an exact track match', () => {
  const rt = show({platform: 'tizen', player: 'tizen', proxy: true, episodes: [
    {number: 1, audios: [ru, en]},
    {number: 2, audios: [{...en, index: 2}, {...ru, index: 1}]},
    {number: 3, audios: [{...ru, index: 1}, ru]}
  ]});
  rt.rows[0].trigger('hover:enter');
  const list = rt.playlists[0];
  assert.deepEqual(Array.from(list, p => new URL(p.url).searchParams.get('voice')), ['2', '1', '2']);
  for (const p of list) {
    assert.equal(p.voiceovers.find(v => v.selected).url, p.url);
    assert.equal(new URL(p.url).searchParams.get('master'), files[0].urls.hls4);
  }
  assert.equal(rt.mediaRequests.length, 0);
});

test('fallback stays at the quality selected by Lampa and never opens a non-URL', () => {
  const rt = show();
  rt.rows[0].trigger('hover:enter');
  const play = rt.internal[0];
  play.url = play.quality['720p'];
  const retries = [];
  for (let i = 0; i < 3; i++) play.error(play, url => retries.push(url));
  assert.deepEqual(retries, [files[1].urls.hls4]);
});

test('invalid subtitle entries do not stop a native launch or modify signed links', () => {
  const url = 'https://subs.example/test.srt' + signed;
  const rt = show({player: 'tvos', episodes: [{number: 1, subtitles: [
    null, {}, {url: 42}, {url: 'missing.srt'}, {lang: 'ru', url}
  ]}]});
  rt.rows[0].trigger('hover:enter');
  const play = rt.internal[0];
  assert.equal(play.subtitles.length, 1);
  assert.equal(play.playlist[0].subtitles[0].url, url);
});

test('special season keeps distinct timecodes, episode zero and three-digit numbers', () => {
  const rt = show({season: 0, episodes: [{number: 0}, {number: 100}]});
  assert.notEqual(rt.rows[0].data('kp-card').element.timeline_hash, rt.rows[1].data('kp-card').element.timeline_hash);
  rt.rows[0].trigger('hover:enter');
  assert.equal(rt.internal[0].title, 'Show s0e00');
  assert.equal(rt.playlists[0].length, 2);
  assert.equal(rt.playlists[0][1].title, 's0e100');
  assert.equal(rt.storage.online_choice_kpapi[111].episodes_view[0], 0);
  assert.ok(rt.rows[1].find('.online-prestige__img').content.some(s => typeof s === 'string' && s.includes('>100<')));
});

test('obsolete saved season is reset before filtering and displaying episodes', () => {
  const rt = show({saved: {season: 99}});
  assert.equal(rt.rows.length, 2);
  assert.equal(rt.storage.online_choice_kpapi[111].season, 0);
});

test('copying a native source with no quality dictionary uses its exact URL', () => {
  const rt = show({player: 'tvos'});
  const copied = [];
  rt.Lampa.Utils.copyTextToClipboard = url => copied.push(url);
  rt.rows[0].trigger('hover:long');
  const menu = rt.menus[0];
  menu.onSelect(menu.items.find(item => item.copylink));
  assert.deepEqual(copied, [files[0].urls.hls4]);
  assert.equal(rt.menus.length, 1);
});

test('a format override applies to a single launch and resets after a failed launch', () => {
  for (const missing of [false, true]) {
    const rt = show({player: 'tvos', episodes: [{number: 1, files: missing ? [] : files}, {number: 2}]});
    rt.rows[0].trigger('hover:long');
    const menu = rt.menus[0];
    menu.onSelect(menu.items.find(item => item.kpformat));
    const formats = rt.menus[1];
    formats.onSelect(formats.items.find(item => item.fmt === 'hls2'));
    if (missing) assert.equal(rt.internal.length, 0);
    else assert.equal(rt.internal[0].url, files[0].urls.hls2);
    rt.rows[1].trigger('hover:enter');
    assert.equal(rt.internal.at(-1).url, files[0].urls.hls4);
    assert.equal(rt.storage.kp_format, 'auto');
  }
});

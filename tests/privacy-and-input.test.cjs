'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {runtime} = require('./runtime.cjs');

function settings(rt) {
  const params = {};
  rt.Lampa.SettingsApi = {addComponent(){}, addParam(p){params[p.param.name] = p;}};
  rt.api.addSettings();
  return params;
}

function boot(rt) {
  const listeners = {};
  rt.Lampa.Component = {add(){}};
  rt.Lampa.Listener = {follow(channel, cb) {listeners[channel] = cb;}};
  rt.Lampa.Template.add = () => {};
  rt.api.startPlugin();
  return listeners;
}

test('startup leaves host console intact and does not send viewing history to another service', () => {
  for (const platform of ['apple_tv', 'apple', 'browser', 'webos', 'android', 'tizen']) {
    const host = Object.freeze({log(){},warn(){},error(){}});
    const rt = runtime({platform, console:host, storage:{kp_token:'fixture-access'}});
    const listeners = boot(rt);
    assert.deepEqual(rt.requests.map(r=>new URL(r.url).pathname), ['/v1/device/info']);
    if (platform === 'tizen') {
      const probe = rt.mediaRequests[0];
      assert.match(probe.url,/\/health$/);
      probe.status = 200;
      probe.responseText = JSON.stringify({ok:true,service:'lampa-kinopub-proxy'});
      probe.onload();
      assert.equal(rt.api.preferredFormat('tizen'),'hls4');
    }
    listeners.full({type:'complite',data:{movie:{id:123}}});
    rt.tickAll();
    assert.equal(rt.mediaRequests.length,platform==='tizen'?1:0);
  }
});

test('a successful HTTP status alone does not enable Tizen manifest reduction', () => {
  for (const body of ['unavailable','{}','{"ok":false,"service":"lampa-kinopub-proxy"}']) {
    const rt = runtime({platform:'tizen'});
    rt.api.checkProxyAvailability();
    const probe = rt.mediaRequests[0];
    probe.status = 200;
    probe.responseText = body;
    probe.onload();
    assert.equal(rt.api.preferredFormat('tizen'),'hls2');
  }
});

test('device codes, account data, signed paths and searches stay out of remote diagnostics', () => {
  const rt = runtime({storage:{kp_log_url:'https://logs.example/kp/',kp_token:'ACCOUNT-FIXTURE'}});
  rt.api.KP.deviceCode(null,()=>{},assert.fail);
  rt.requests.at(-1).ok({code:'DEVICE-FIXTURE',user_code:'PIN-FIXTURE'});
  rt.api.KP.search(null,'SEARCH-FIXTURE','movie',()=>{},assert.fail);
  rt.requests.at(-1).ok({items:[]});
  rt.api.KP.deviceNotify(null,{title:'NAME-FIXTURE'},()=>{},assert.fail);
  rt.requests.at(-1).ok({status:200});
  const view={reset(){},filter(){},loading(){},draw(items, options){options.onEnter(items[0]);}};
  const src=new rt.api.kpapi(view,{movie:{id:2,title:'TITLE-FIXTURE'}});
  src.find(2);
  rt.requests.at(-1).ok({item:{videos:[{files:[{quality:'720p',urls:{hls2:'https://cdn.example/PATH-FIXTURE?sig=SIGN-FIXTURE'}}]}]}});
  rt.tickAll();
  const batch = rt.mediaRequests[0];
  assert.equal(batch.url,'https://logs.example/kp/logs');
  assert.equal(batch.method,'POST');
  assert.doesNotMatch(batch.body,/-FIXTURE|cdn\.example/);
  assert.doesNotMatch(JSON.stringify(rt.logs),/-FIXTURE|cdn\.example/);
  assert.ok(JSON.parse(batch.body).some(r => r.data.playlist===1));
  batch.onerror();
  rt.tickAll();
  assert.equal(rt.mediaRequests.length,1,'no retry loop');
});

test('changing or disabling logging discards pending and in-flight batches', () => {
  const rt = runtime({storage:{kp_log_url:'http://192.168.1.10:8088'}});
  const params = settings(rt);
  rt.tickAll();
  const old = rt.mediaRequests[0];
  assert.equal(old.url,'http://192.168.1.10:8088/logs');
  rt.api.KP.deviceCode(null,()=>{},assert.fail);
  rt.storage.kp_log_url='https://logs.example';
  params.kp_log_url.onChange();
  assert.equal(old.aborted,true);
  old.onload();
  rt.tickAll();
  assert.equal(rt.mediaRequests.length,1);
  rt.api.KP.deviceCode(null,()=>{},assert.fail);
  rt.storage.kp_log_url='';
  params.kp_log_url.onChange();
  rt.tickAll();
  assert.equal(rt.mediaRequests.length,1);
});

test('rejects invalid service settings before sending credentials or logs', () => {
  for (const value of ['http://proxy.example','https://user@proxy.example','https://proxy.example?q=1','https://bad host',{}]) {
    const rt = runtime({storage:{kp_token:'fixture',kp_proxy:value,kp_log_url:value}});
    let reason;
    rt.api.KP.profile(null,assert.fail,(_xhr,s)=>{reason=s;});
    rt.tickAll();
    assert.equal(reason,'invalid_proxy');
    assert.equal(rt.requests.length,0);
    assert.equal(rt.mediaRequests.length,0);
  }
  const rt = runtime({storage:{kp_token:'fixture',kp_proxy:'https://proxy.example/path/'}});
  rt.api.KP.profile(null,()=>{},assert.fail);
  assert.equal(rt.requests[0].url,'https://proxy.example/path/https://api.service-kp.com/v1/user');
});

test('malformed token responses preserve an existing grant', () => {
  for (const grant of [{access_token:{}},{access_token:' '},{access_token:'new',refresh_token:[]},
    {access_token:'new',error:'failed'}]) {
    const rt = runtime({storage:{kp_token:'existing',kp_refresh:'renewal'}});
    let errors=0;
    rt.api.KP.refresh(null,assert.fail,()=>errors++);
    rt.requests[0].ok(grant);
    assert.equal(errors,1);
    assert.equal(rt.storage.kp_token,'existing');
    assert.equal(rt.storage.kp_refresh,'renewal');
  }
});

test('template data treats catalogue punctuation as text, leaving playback fields unchanged', () => {
  const rt = runtime();
  const title='A & B <cut> $5 {time}';
  const c = new rt.api.component({movie:{id:42,title,tagline:'<tagline>',release_date:'<date>'}});
  const model = {title,info:'<description>',quality:'720p',kp:{audios:[{lang:'rus',type:{short_title:'<dub>'}}]}};
  c.draw([model]);
  const view = rt.rows[0].element;
  assert.equal(view.title,'A &amp; B &lt;cut&gt; &#36;5 &#123;time&#125;');
  assert.match(view.info,/&lt;tagline&gt;/);
  assert.match(view.info,/&lt;description&gt;/);
  assert.match(view.voices,/&lt;dub&gt;/);
  assert.equal(model.title,title);
  assert.equal(model.info,'<description>');
  assert.equal('kp' in view,false);
  c.similars([{title:'<film>',rating:'<rating>',countries:['<country>'],categories:['<genre>']}]);
  const folder=rt.scrolled.at(-1).element;
  assert.equal(folder.title,'&lt;film&gt;');
  assert.doesNotMatch(folder.info,/<(rating|country|genre)>/);
});

test('series with only original_name do not share episode progress with other shows', () => {
  const rt=runtime();
  for (const title of ['Alpha','Beta']) {
    const c = new rt.api.component({movie:{id:42,name:title,original_name:title}});
    c.draw([{season:1,episode:2,kp:{audios:[]}}]);
  }
  const keys = rt.rows.map(r => r.data('kp-card').element.timeline_hash);
  assert.deepEqual(keys,['12Alpha','12Beta']);
});

test('quality cap survives missing renditions and an explicit oversized native choice', () => {
  const rt = runtime({storage:{kp_token:'fixture',player:'tvos',kp_max_quality:'720'}});
  const files = [{quality:'1080p',urls:{hls4:'https://cdn.example/1080.m3u8'}}];
  assert.equal(rt.api.pickStream(rt.api.parseFiles(files),'hls4'),null);
  const view={reset(){},filter(){},loading(){},draw(items, options){options.onEnter(items[0],null,{quality:'1080p'});}};
  const src = new rt.api.kpapi(view,{movie:{id:11,title:'Film'}});
  src.find(11);
  rt.requests[0].ok({item:{videos:[{files}]}});
  assert.equal(rt.internal.length,0);
  assert.equal(rt.notices.at(-1),'online_nolink');
});

test('Tizen wraps only HLS4, preserving signed HLS2 fallback and the per-show choice', () => {
  const rt=runtime({platform:'tizen', storage:{player:'tizen',kp_token:'fixture'}});
  rt.api.setProxy(true);
  const view = new rt.api.component({movie:{id:11,name:'Show'}});
  view.activity={loader(){},toggle(){}};
  const source = new rt.api.kpapi(view,{movie:{id:11,name:'Show'}});
  const audios = [1,2].map(index=>({index,lang:'rus',author:{title:'Studio '+index}}));
  const signed='https://cdn.example/720.m3u8?sig=a%2Bb+c';
  source.find(11);
  rt.requests[0].ok({item:{title:'Show',seasons:[{number:1,episodes:[
    {number:1,audios,files:[{quality:'720p',urls:{hls4:signed}}]},
    {number:2,audios,files:[{quality:'720p',urls:{hls2:signed}}]}
  ]}]}});
  rt.rows[0].trigger('hover:enter');
  const playlist=rt.playlists[0];
  assert.match(playlist[0].url,/manifest-proxy/);
  assert.equal(playlist[1].url,signed);
  const other=rt.internal[0].voiceovers[1];
  other.onSelect(other);
  rt.tickAll();
  assert.equal(rt.storage.online_choice_kpapi[11].voice_key,other.voice_key);
  assert.equal(rt.mediaRequests.length,0);
});

test('region change requires the device identifier and successful application', () => {
  const rt = runtime({storage:{kp_token:'fixture'}});
  const results=[];
  rt.api.setupRegion(true,ok=>results.push(ok));
  rt.requests[0].ok({device:{hardware:'Apple TV'}});
  assert.equal(rt.requests.length,1);
  rt.api.setupRegion(true,ok=>results.push(ok));
  rt.requests.at(-1).ok({device:{id:42}});
  rt.requests.at(-1).ok({items:[null,{id:5,location:'ru'}]});
  rt.requests.at(-1).ok({status:403});
  assert.deepEqual(results,[false,false]);
  assert.equal(rt.storage.kp_region_set,undefined);
});

test('explicit HLS2 on Tizen starts without contacting the HLS4 proxy', () => {
  const rt=runtime({platform:'tizen', storage:{kp_format:'hls2'}});
  boot(rt);
  rt.tickAll();
  assert.equal(rt.mediaRequests.length,0);
  assert.equal(rt.api.preferredFormat('tizen'),'hls2');
});

test('API responses encoded as text are decoded once and malformed data stops cleanly', () => {
  const rt=runtime({storage:{kp_token:'fixture'}});
  let result, error;
  rt.api.KP.item(null,12,r=>{result=r.item.id;},assert.fail);
  rt.requests[0].ok('{"item":{"id":12}}');
  assert.equal(result,12);
  rt.api.KP.item(null,12,assert.fail,(_x,s)=>{error=s;});
  rt.requests[1].ok('not JSON');
  assert.equal(error,'bad_response');
});

test('a failed internal launch clears voice state and does not mark the episode', () => {
  const rt=runtime({playerError:true,storage:{kp_token:'fixture'}});
  let marked=false;
  const view={reset(){},filter(){},loading(){},draw(items, options){
    items[0].mark=()=>{marked=true;};
    options.onEnter(items[0]);
  }};
  const src=new rt.api.kpapi(view,{movie:{id:5,title:'Fixture'}});
  src.find(5);
  rt.requests[0].ok({item:{videos:[{audios:[{lang:'rus'}],files:[{quality:'720p',urls:{hls2:'https://cdn.example/a'}}]}]}});
  assert.equal(marked,false);
  assert.equal(rt.api.getPendingVoice(),null);
  assert.deepEqual(rt.notices,['kp_player_handoff_error']);
});

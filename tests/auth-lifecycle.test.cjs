'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {runtime} = require('./runtime.cjs');

const grant = {code:'device-fixture', user_code:'DISPLAY-FIXTURE', interval:5, expires_in:600};
function startSource(rt) {
  const component = new rt.api.component({movie:{id:42,title:'Fixture'}});
  const loading = [];
  component.activity = {loader(value){loading.push(value);},toggle(){}};
  rt.Lampa.Activity.active = () => ({activity:component.activity});
  component.initialize();
  return {component,loading};
}

test('a source waiting for login stops its loader and owns the pending code request', () => {
  const rt = runtime(), {component,loading} = startSource(rt);
  assert.equal(loading.at(-1),false);
  component.destroy();
  const request = rt.requests[0];
  assert.equal(request.cleared,true);
  request.ok(grant);
  rt.tickAll();
  assert.equal(rt.modals.length,0);
  assert.equal(rt.requests.length,1);
});

test('destroy and back from a previous source cannot close a newer login', () => {
  const rt = runtime(), {component} = startSource(rt);
  rt.requests[0].ok(grant);
  const previous = rt.modals[0];
  rt.api.openAuthModal();
  const current = rt.requests.at(-1);
  current.ok(grant);
  component.destroy();
  previous.onBack();
  rt.tickAll();
  assert.equal(current.cleared,false);
  assert.equal(rt.requests.length,3);
  assert.equal(new URLSearchParams(rt.requests.at(-1).body).get('grant_type'),'device_token');
});

test('a closed source does not reopen an activity during device confirmation', () => {
  const rt = runtime(), {component} = startSource(rt);
  let replacements = 0;
  rt.Lampa.Activity.replace = () => replacements++;
  rt.requests[0].ok(grant);
  rt.tickAll();
  rt.requests.at(-1).ok({access_token:'fixture-access',refresh_token:'fixture-refresh'});
  const check = rt.requests.at(-1);
  assert.match(check.url,/\/device\/info$/);
  component.destroy();
  check.ok({device:{id:42}});
  rt.requests.at(-1).ok({status:200});
  assert.equal(replacements,0);
});

test('a valid login resumes only its own active source after device confirmation', () => {
  for (const switched of [false,true]) {
    const rt = runtime();
    startSource(rt);
    let replacements = 0;
    rt.Lampa.Activity.replace = () => replacements++;
    rt.requests[0].ok({...grant,user_code:123456});
    assert.equal(rt.modals[0].html.find('.selector').value,'123456');
    rt.tickAll();
    rt.requests.at(-1).ok({access_token:'fixture-access',refresh_token:'fixture-refresh'});
    if (switched) rt.Lampa.Activity.active = () => ({activity:{}});
    rt.requests.at(-1).ok({device:{id:42}});
    rt.requests.at(-1).ok({status:200});
    assert.equal(replacements,switched ? 0 : 1);
    assert.equal(rt.api.KP.deviceReady(),true);
    assert.doesNotMatch(JSON.stringify(rt.logs),/device-fixture|123456/);
  }
});

test('login cancels cleanly when another modal is visible or the device code is incomplete', () => {
  for (const [modalPresent, response] of [[true,grant],[false,{code:grant.code}],
      [false,{...grant,user_code:' '}],[false,{...grant,code:{}}]]) {
    const rt = runtime({modalPresent});
    let cancelled = 0, closed = 0;
    rt.Lampa.Modal.close = () => closed++;
    rt.api.openAuthModal(assert.fail,() => cancelled++);
    rt.requests[0].ok(response);
    rt.tickAll();
    assert.equal(cancelled,1);
    assert.equal(closed,0);
    assert.equal(rt.requests[0].cleared,true);
    assert.equal(rt.modals.length,0);
    assert.equal(rt.requests.length,1);
    assert.doesNotMatch(JSON.stringify(rt.logs),/device-fixture|DISPLAY-FIXTURE/);
  }
});

test('logout cancels both a pending code and an in-flight activation poll', () => {
  for (const polling of [false,true]) {
    const rt = runtime();
    const settings = {};
    rt.Lampa.SettingsApi = {addComponent(){},addParam(p){settings[p.param.name]=p;}};
    rt.api.addSettings();
    settings.kp_action_login.onChange();
    if (polling) { rt.requests[0].ok(grant); rt.tickAll(); }
    const pending = rt.requests.at(-1);
    settings.kp_action_logout.onChange();
    assert.equal(pending.cleared,true);
    pending.ok(polling ? {access_token:'late-access'} : grant);
    rt.tickAll();
    assert.equal(rt.api.KP.hasToken(),false);
    assert.equal(rt.requests.length,polling ? 2 : 1);
  }
});

test('device notification never reports a final HTTP 401 or 403 as a successful login', () => {
  for (const [status,canRefresh] of [[401,true],[401,false],[403,true]]) {
    const rt = runtime({storage:{kp_token:'fixture-access',kp_refresh:canRefresh?'fixture-refresh':''}});
    let ready = 0, errors = 0;
    rt.api.notifyDeviceIdentity(null,() => ready++,() => errors++);
    rt.requests[0].ok({device:{id:42}});
    rt.requests[1].fail({status});
    if (status===401 && canRefresh) {
      rt.requests[2].ok({access_token:'renewed-access',refresh_token:'renewed-refresh'});
      rt.requests[3].fail({status});
    }
    assert.equal(ready,0);
    assert.equal(errors,1);
    assert.equal(rt.api.KP.deviceReady(),false);
    assert.equal(rt.api.KP.hasToken(),true);
  }
});

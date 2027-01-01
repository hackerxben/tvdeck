'use strict';

var assert = require('assert');
var EventEmitter = require('events').EventEmitter;
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var handler;
var networkRequests = [];
var redirectTarget = null;
var redirectStatus = 302;
var fakeNow = 1000000;
var httpStub = {
  createServer: function (requestHandler) {
    handler = requestHandler;
    return {
      listen: function (port, host, callback) {
        if (callback) callback();
      }
    };
  },
  request: function (options, callback) {
    networkRequests.push(options);
    var req = new EventEmitter();
    req.write = function () {};
    req.setTimeout = function () {};
    req.abort = function () {};
    req.end = function () {
      var res = new EventEmitter();
      res.statusCode = networkRequests.length === 1 && redirectTarget ? redirectStatus : 200;
      res.headers = {};
      res.resume = function () {};
      if (res.statusCode >= 300 && res.statusCode < 400) res.headers.location = redirectTarget;
      callback(res);
      if (res.statusCode === 200) {
        res.emit('data', Buffer.from('[]'));
        res.emit('end');
      }
    };
    return req;
  }
};
var fsStub = {
  existsSync: function () { return false; },
  readFileSync: function () {
    return JSON.stringify({ haUrl: 'https://ha.example', haToken: 'test-token' });
  },
  writeFileSync: function () {}
};
var modules = {
  http: httpStub,
  https: httpStub,
  tls: {},
  crypto: {
    randomBytes: function (size) { return Buffer.alloc(size); }
  },
  fs: fsStub,
  path: path,
  url: require('url'),
  os: {
    networkInterfaces: function () {
      return { eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.10' }] };
    }
  }
};

vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'service', 'service.js'), 'utf8'), {
  require: function (name) {
    if (!modules[name]) throw new Error('Unexpected require: ' + name);
    return modules[name];
  },
  process: { env: { TV_HOST: 'test' }, version: 'test' },
  Date: { now: function () { return fakeNow; } },
  Buffer: Buffer,
  Promise: Promise,
  console: { log: function () {} },
  setTimeout: setTimeout,
  clearTimeout: clearTimeout
}, { filename: 'service.js' });

function request(method, url, origin, host, remoteAddress) {
  var req = {
    method: method,
    url: url,
    headers: { host: host || '127.0.0.1:8085' },
    socket: { remoteAddress: remoteAddress || '127.0.0.1' }
  };
  if (origin !== undefined) req.headers.origin = origin;
  var res = {
    headers: {},
    status: null,
    body: '',
    setHeader: function (name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead: function (status, headers) {
      this.status = status;
      Object.keys(headers).forEach(function (name) {
        res.headers[name.toLowerCase()] = headers[name];
      });
    },
    end: function (body) { this.body = body || ''; }
  };
  handler(req, res);
  return res;
}

function requestAndWait(method, url, origin, host, remoteAddress) {
  var res = request(method, url, origin, host, remoteAddress);
  return new Promise(function (resolve) {
    function waitForResponse() {
      if (res.status !== null) resolve(res);
      else setTimeout(waitForResponse, 0);
    }
    waitForResponse();
  });
}

var trustedInfo = request('GET', '/api/info', 'http://localhost:5173');
assert.strictEqual(trustedInfo.status, 200);
assert.strictEqual(trustedInfo.headers['access-control-allow-origin'], 'http://localhost:5173');
assert.strictEqual(trustedInfo.headers.vary, 'Origin');
assert.ok(JSON.parse(trustedInfo.body).phoneUrl);
assert.strictEqual(Object.prototype.hasOwnProperty.call(JSON.parse(trustedInfo.body), 'pin'), false);
var pin = require('url').parse(JSON.parse(trustedInfo.body).phoneUrl, true).query.pin;
assert.ok(/^\d{6}$/.test(pin));

var hostileInfo = request('GET', '/api/info', 'https://attacker.example');
assert.strictEqual(hostileInfo.status, 403);
assert.strictEqual(hostileInfo.headers['access-control-allow-origin'], undefined);

var absentOriginInfo = request('GET', '/api/info');
assert.strictEqual(absentOriginInfo.status, 403);

var absentOriginInbox = request('GET', '/api/inbox');
assert.strictEqual(absentOriginInbox.status, 403);

var hostileAction = request('POST', '/api/key', 'https://attacker.example');
assert.strictEqual(hostileAction.status, 403);

var nullOrigin = request('GET', '/', 'null');
assert.strictEqual(nullOrigin.status, 403);

var companion = request('GET', '/', 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.10');
assert.strictEqual(companion.status, 200);
assert.strictEqual(companion.headers['access-control-allow-origin'], 'http://192.168.1.8:8085');

var protectedSettings = request('GET', '/api/settings?pin=wrong', 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.10');
assert.strictEqual(protectedSettings.status, 403);

for (var i = 0; i < 5; i++) {
  var wrongPin = request('GET', '/api/settings?pin=wrong', 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.30');
  assert.strictEqual(wrongPin.status, 403);
}
var lockedPin = request('GET', '/api/settings?pin=' + pin, 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.30');
assert.strictEqual(lockedPin.status, 403);
fakeNow += 30000;
for (i = 0; i < 5; i++) {
  wrongPin = request('GET', '/api/settings?pin=wrong', 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.30');
  assert.strictEqual(wrongPin.status, 403);
}
assert.strictEqual(request('GET', '/api/settings?pin=' + pin, 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.30').status, 403);
fakeNow += 59999;
assert.strictEqual(request('GET', '/api/settings?pin=' + pin, 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.30').status, 403);
fakeNow++;
assert.strictEqual(request('GET', '/api/settings?pin=' + pin, 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.30').status, 200);
var otherClientPin = request('GET', '/api/settings?pin=' + pin, 'http://192.168.1.8:8085', '192.168.1.8:8085', '192.168.1.31');
assert.strictEqual(otherClientPin.status, 200);

var companionInfo = request('GET', '/api/info', 'http://192.168.1.8:8085', '192.168.1.8:8085');
assert.strictEqual(companionInfo.status, 403);

var options = request('OPTIONS', '/api/key', 'http://127.0.0.1:5173');
assert.strictEqual(options.status, 204);
assert.strictEqual(options.headers['access-control-allow-origin'], 'http://127.0.0.1:5173');
assert.strictEqual(options.headers['access-control-allow-methods'], 'GET, POST, OPTIONS');

var index = fs.readFileSync(path.join(__dirname, '..', 'app', 'index.html'), 'utf8');
var service = fs.readFileSync(path.join(__dirname, '..', 'service', 'service.js'), 'utf8');
assert.ok(index.indexOf('TVDECK_CHECK_UPDATE') === -1);
assert.ok(index.indexOf('api.github.com') === -1);
assert.ok(service.indexOf('TVDECK_SERVICE_FRESH') === -1);
assert.ok(service.indexOf('cdn.jsdelivr.net') === -1);

var storeSource = fs.readFileSync(path.join(__dirname, '..', 'app', 'js', 'store.js'), 'utf8');
function loadStore(saved) {
  var values = { 'tvdeck:v1': saved || null };
  var context = {
    localStorage: {
      getItem: function (key) { return values[key]; },
      setItem: function (key, value) { values[key] = value; }
    }
  };
  vm.runInNewContext(storeSource, context);
  return context.Store;
}
assert.strictEqual(loadStore().get('showWeather'), false);
assert.strictEqual(loadStore(JSON.stringify({ showWeather: true })).get('showWeather'), true);

networkRequests.length = 0;
redirectTarget = 'https://ha.example:443/redirected';
requestAndWait('GET', '/api/ha/states', 'http://127.0.0.1:5173').then(function (sameOrigin) {
  assert.strictEqual(sameOrigin.status, 200);
  assert.strictEqual(networkRequests.length, 2);
  assert.strictEqual(networkRequests[0].headers.Authorization, 'Bearer test-token');
  assert.strictEqual(networkRequests[1].headers.Authorization, 'Bearer test-token');

  networkRequests.length = 0;
  redirectTarget = 'https://attacker.example/collect';
  redirectStatus = 307;
  return requestAndWait('GET', '/api/ha/states', 'http://127.0.0.1:5173');
}).then(function (crossOrigin) {
  assert.strictEqual(crossOrigin.status, 200);
  assert.strictEqual(networkRequests.length, 2);
  assert.strictEqual(networkRequests[0].headers.Authorization, 'Bearer test-token');
  assert.strictEqual(networkRequests[1].headers.Authorization, undefined);
  console.log('service security, weather defaults, origin and local-code tests passed');
}).catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});

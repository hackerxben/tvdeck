'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var handler;
var httpStub = {
  createServer: function (requestHandler) {
    handler = requestHandler;
    return {
      listen: function (port, host, callback) {
        if (callback) callback();
      }
    };
  }
};
var fsStub = {
  existsSync: function () { return false; },
  readFileSync: function () { throw new Error('No test config'); },
  writeFileSync: function () {}
};
var modules = {
  http: httpStub,
  https: {},
  tls: {},
  crypto: {},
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

var trustedInfo = request('GET', '/api/info', 'http://localhost:5173');
assert.strictEqual(trustedInfo.status, 200);
assert.strictEqual(trustedInfo.headers['access-control-allow-origin'], 'http://localhost:5173');
assert.strictEqual(trustedInfo.headers.vary, 'Origin');
assert.ok(JSON.parse(trustedInfo.body).phoneUrl);
assert.strictEqual(Object.prototype.hasOwnProperty.call(JSON.parse(trustedInfo.body), 'pin'), false);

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

console.log('service origin and local-code tests passed');

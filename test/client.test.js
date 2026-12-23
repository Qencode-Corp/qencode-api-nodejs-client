const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const QencodeApiClient = require('../QencodeApiClient');
const RetrySettings = require('../Classes/RetrySettings');
const { version } = require('../package.json');

const UNKNOWN = /may or may not have started/;

let server, base, requests, handlers, realConsoleError;

function json(res, body, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

// Fake API. handlers[method] can replace the default answer of a method.
beforeEach(async () => {
    RetrySettings.delay = 1;
    realConsoleError = console.error;
    console.error = () => {};
    requests = [];
    handlers = {
        access_token: (req, res) => json(res, { error: 0, token: 'session' }),
        create_task: (req, res) => json(res, { error: 0, task_token: 'task1', upload_url: base + '/upload' }),
        start_encode: (req, res) => json(res, { error: 0, status_url: base + '/v1/status' }),
        start_encode2: (req, res) => json(res, { error: 0, status_url: base + '/v1/status' }),
        status: (req, res) => json(res, { error: 0, statuses: { task1: { status: 'encoding' } } })
    };
    server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            const method = req.url.split('/').pop();
            requests.push({ method, url: req.url, body, headers: req.headers });
            handlers[method](req, res);
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
    console.error = realConsoleError;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

const count = method => requests.filter(r => r.method === method).length;

async function newTask() {
    const client = await new QencodeApiClient({ key: 'not-a-real-key', endpoint: base });
    return { client, task: await client.CreateTask() };
}

const starts = {
    start_encode: task => task.Start('profile', 'https://example.com/video.mp4'),
    start_encode2: task => task.StartCustom({ source: 'https://example.com/video.mp4', format: [] })
};

// A free port with nothing listening on it
async function closedPort() {
    const probe = http.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    return port;
}

for (const [method, start] of Object.entries(starts)) {
    test(`${method}: sent once when the reply is lost`, async () => {
        const { task } = await newTask();
        handlers[method] = req => req.socket.destroy();
        await assert.rejects(start(task), err => UNKNOWN.test(err.message) && err.code === 'ECONNRESET');
        assert.strictEqual(count(method), 1);
    });

    test(`${method}: sent once after a timeout`, async () => {
        const { client, task } = await newTask();
        client.ConnectTimeout = 0.2;
        handlers[method] = () => {};
        await assert.rejects(start(task), UNKNOWN);
        assert.strictEqual(count(method), 1);
    });

    test(`${method}: sent once after an HTTP error, which is reported`, async () => {
        const { task } = await newTask();
        handlers[method] = (req, res) => json(res, { error: 1, message: 'try later' }, 503);
        await assert.rejects(start(task), err =>
            UNKNOWN.test(err.message) && /503: try later/.test(err.message) && err.status === 503);
        assert.strictEqual(count(method), 1);
    });

    test(`${method}: repeated after 429 Too Many Requests`, async () => {
        const { task } = await newTask();
        const answer = handlers[method];
        handlers[method] = (req, res) => {
            if (count(method) < 3) {
                res.writeHead(429, { 'Content-Type': 'text/html' });
                res.end('<html>429 Too Many Requests</html>');
            } else {
                answer(req, res);
            }
        };
        await start(task);
        assert.strictEqual(count(method), 3);
    });

    test(`${method}: repeated while the connection is refused`, async () => {
        const { client, task } = await newTask();
        const port = await closedPort();
        client.url = `http://127.0.0.1:${port}/`;

        // The API comes up on that port after the second refused attempt
        const late = http.createServer((req, res) => {
            requests.push({ method, headers: req.headers });
            json(res, { error: 0, status_url: base + '/v1/status' });
        });
        let failures = 0;
        RetrySettings.delay = 100;
        console.error = () => { if (++failures === 2) late.listen(port, '127.0.0.1'); };
        try {
            await start(task);
        } finally {
            late.closeAllConnections();
            late.close();
        }
        assert.ok(failures >= 2);
        assert.strictEqual(count(method), 1);
        assert.strictEqual(task.statusUrl, base + '/v1/status');
    });
}

test('job start: not repeated when a redirect leads to a refused connection', async () => {
    const { task } = await newTask();
    const port = await closedPort();
    handlers.start_encode2 = (req, res) => {
        res.writeHead(307, { Location: `http://127.0.0.1:${port}/v1/start_encode2` });
        res.end();
    };
    await assert.rejects(starts.start_encode2(task), UNKNOWN);
    assert.strictEqual(count('start_encode2'), 1);
});

test('job start: an unreadable answer is reported as unknown', async () => {
    const { task } = await newTask();
    handlers.start_encode2 = (req, res) => res.end('<html></html>');
    await assert.rejects(starts.start_encode2(task), UNKNOWN);
    assert.strictEqual(count('start_encode2'), 1);
});

test('job start: an API error keeps its own message', async () => {
    const { task } = await newTask();
    handlers.start_encode2 = (req, res) => json(res, { error: 5, message: 'Bad query' });
    await assert.rejects(starts.start_encode2(task), { message: 'Bad query' });
});

test('create_task and status are repeated after lost replies and HTTP errors', async () => {
    for (const method of ['create_task', 'status']) {
        const answer = handlers[method];
        handlers[method] = (req, res) => {
            if (count(method) === 1) return req.socket.destroy();
            if (count(method) === 2) return json(res, {}, 502);
            answer(req, res);
        };
    }
    const { task } = await newTask();
    assert.strictEqual((await task.GetStatus()).status, 'encoding');
    assert.strictEqual(count('create_task'), 3);
    assert.strictEqual(count('status'), 3);
});

test('requests other than job starts stop after 20 attempts', async () => {
    const { task } = await newTask();
    handlers.status = (req, res) => json(res, {}, 500);
    await assert.rejects(task.GetStatus(), /All attempts to execute request failed/);
    assert.strictEqual(count('status'), 20);
});

test('GetStatus gives up when the main status URL does not know the task', async () => {
    const { task } = await newTask();
    handlers.status = (req, res) => json(res, { error: 0, statuses: { task1: null } });
    await assert.rejects(task.GetStatus(), /task1 was not found/);
    assert.strictEqual(count('status'), RetrySettings.unknownTaskAttempts);
});

test('GetStatus falls back to the main status URL', async () => {
    const { task } = await newTask();
    handlers.old_status = (req, res) => json(res, { error: 0, statuses: { task1: null } });
    task.statusUrl = base + '/v1/old_status';
    assert.strictEqual((await task.GetStatus()).status, 'encoding');
    assert.strictEqual(count('old_status'), 1);
    assert.strictEqual(count('status'), 1);
});

test('every request sends the SDK name and version as User-Agent', async () => {
    const { task } = await newTask();
    await starts.start_encode(task);
    await starts.start_encode2(task);
    await task.GetStatus();
    assert.deepStrictEqual(requests.map(r => r.method),
        ['access_token', 'create_task', 'start_encode', 'start_encode2', 'status']);
    for (const request of requests) {
        assert.strictEqual(request.headers['user-agent'], `Qencode NODE API SDK ${version}`);
    }
});

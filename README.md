qencode-api-node-client
====================

Node library for interacting with the Qencode API.

### Installation

    npm install qencode-api --save

### Usage

Load the library:

    const QencodeApiClient = require('qencode-api');

Instantiate Qencode API Client (inside an `async` function):

    const qencodeApiClient = await new QencodeApiClient(apiKey);

Or:

    const qencodeApiClient = await new QencodeApiClient({key: apiKey, endpoint: 'https://api-us-west.qencode.com'});

Create a new job:

```javascript
let task = await qencodeApiClient.CreateTask();
await task.Start(transcodingProfiles, videoUrl, transferMethod, payload, OutputPathVariables);
```

Query an existing job:

```javascript
let response = await task.GetStatus();
```

### Retries

A failed request is repeated up to 20 times, 3 seconds apart. Starting a job (`Start` and `StartCustom`) is the
exception: it is repeated only when no connection to the API could be made, or when the API answers "429 Too Many
Requests". After a timeout, a dropped connection or another HTTP error the job may or may not have started, so the SDK throws an error instead of risking a second job. Check the
task before you start it again:

```javascript
try {
    await task.StartCustom(transcodingParams);
} catch (err) {
    console.error(err.message);
    // throws, or returns an object without `status`, if the API has no status for the task
    console.log(await task.GetStatus());
}
```

## Copyright
Copyright 2018 Qencode, Inc.

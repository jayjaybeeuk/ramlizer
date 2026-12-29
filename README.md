# ramlizer

It's a strategizer for RAML.

## What?

More specifically it's an API mock service that supports the use of strategies, and allows configuration of the mocking service to follow specific strategies. For multiple RAML files, supporting version 1.0 of the RAML specification.

## Why?

Let's say you've got an API service with an endpoint. You've got some UI that displays differently depending on the response from that endpoint.

If your endpoint only behaves different due to backend changes, you don't have an easy way to trigger this from your UI, so how do you check your different UI states?

ramlizer solves this problem by letting you configure how a mock endpoint behaves, while the endpoint is still running. No stopping, changing conditions and restarting, it's all live and real-time.

## How?

ramlizer runs its own API alongside your mocked API (hopefully you don't have a `/ramlizer` endpoint!). Call this API to configure how your mocked API responds.

The POST endpoint takes four parameters in a JSON payload:

- route (The endpoint route to affect)
- method (The http method to affect)
- [nextResponseCode] (The next response code the endpoint should produce)
- [nextExampleName] (The next named example the endpoint should use)

Usually RAML endpoints only have one example, so how to define multiple ones?

#### Multiple RAML examples

We use the 'examples' attribute for for your endpoint responses. By default it will return the first of these. You can then select which example to run for the next call to the endpoint.

Here's an example of examples:

```raml
/login:
  post:
    responses:
      400:
        body:
          properties:
            errorList:
              type: object
              properties:
                fieldName:
                  type: string
                  example: 'field'
          examples:
            badUsername:
              errorList:
                -
                  fieldName: username
            badPassword:
              errorList:
                -
                  fieldName: password
```

And here's the JSON payload sent to ramlizer to select one of those examples:

```json
{
  "route": "/login",
  "method": "post",
  "nextResponseCode": "400",
  "nextExampleName": "badPassword"
}
```

And here's the JSON response when you call the `/login` endpoint:

```json
{
  "errorList": [
    {
      "fieldName": "password"
    }
  ]
}
```

#### Admin interface

Open **http://localhost:8080/ramlizer/** while ramlizer is running to switch scenarios from a browser instead of with `curl`:

![The ramlizer admin page: RAML files with their live status on the left, endpoints and their responses in the middle, live requests on the right](docs/images/admin-overview.png)

- **Switch responses** – every endpoint lists each response code and named example declared in the RAML (plus "generated" for responses ramlizer synthesises). Click one and the very next call to that endpoint returns it.
- **Preview & try** – see the exact payload that will be served, and fire a real request at the mock from the page.
- **Switch RAML files** – turn whole files on or off. When two enabled files declare the same method and route, the one listed first serves it and the other is marked *shadowed*, so you can keep alternative versions of an API side by side and flip between them. A file that can't be loaded is listed with its error and the rest are still served.
- **Reload RAML** – re-read the folder from disk to pick up edited, added or removed files without restarting.
- **Live requests** – a running log of calls to the mock, showing which status and example each one received.
- **Copy curl** – copies the configuration call for the current selection, ready to paste into a test script.
- **Live status and Pull latest** – for files with a `source` URL, see whether they are in step with the live spec and update them. See [Pulling from the admin page](#pulling-from-the-admin-page).

![POST /login opened in the admin page: the 400 badPassword response is selected, with its preview and the result of trying it](docs/images/admin-expanded.png)

Pass `--no-ui` to turn the interface off; the API below stays available.

#### Pulling from the admin page

Put a `ramlizer.config.json` in the RAML folder (or point `--config` at one) to say where files come from. Keys are RAML file paths relative to the config file:

```json
{
  "headers": { "Authorization": "Bearer ${API_TOKEN}" },
  "specs": {
    "example_users.raml": { "source": "https://api.example.com/users.raml" },
    "example_login.raml": { "source": "https://api.example.com/login.raml" }
  }
}
```

`headers` can be set for all files or per file, and `${NAME}` is read from the environment so tokens need not be committed.

For each of those files the RAML files panel shows the local path, the live address (credentials and query values are hidden) and:

- **A status light**, checked when the page opens and again when the file changes and is reloaded: green is in step, red is out of step, amber means the live spec could not be fetched or read. Comment and formatting differences count as in step. Checking does not write to your spec file.
- **A ✓ or ⚠ icon.** Click it for the number of contract changes and the details, with breaking ones marked. **Check again** is there too.
- **Pull latest.** Downloads the source into the file, then reloads. Scenario choices are kept for operations that still exist. If the download fails or doesn't parse, the existing file is kept and the mock keeps serving it.

With more than one such file, **Pull all** pulls them together. Each gets its own result, so one failing download doesn't stop the others.

![The popover for an out-of-step file, listing five contract changes with two marked as breaking](docs/images/live-changes.png)

Things to know:

- Only the file at the `source` URL is downloaded. Anything it pulls in with `!include` or `uses` is read from your local copy, so changes to those files are neither detected nor pulled.
- The local file must already exist: ramlizer does not load specs straight from a URL.
- A check writes a short-lived `.pulling-*` file next to the spec.
- Only the `source` URLs in your config are ever fetched.
- Embedding ramlizer? Pass `config` (a path or the object itself) to `createRamlizer`; `checkLive()` and `pullLatest()` are on the instance.

#### Admin API

The interface is built on a JSON API under the same endpoint (`/ramlizer` by default), which you can also call from test suites:

| Method | Path | Body | Purpose |
| --- | --- | --- | --- |
| `GET` | `/ramlizer/api/state` | – | Loaded files, every operation with its responses and examples, and the current selection |
| `POST` | `/ramlizer/api/select` | `{ "method", "route", "code"?, "example"? }` or an array of them | Switch one or many endpoints. Unknown codes or example names return `400` |
| `POST` | `/ramlizer/api/reset` | `{}` or `{ "method", "route" }` | Restore defaults for everything, or for one endpoint |
| `POST` | `/ramlizer/api/spec` | `{ "id": "example_login.raml", "enabled": false }` | Turn a RAML file on or off |
| `POST` | `/ramlizer/api/reload` | `{}` | Re-read RAML files from disk |
| `POST` | `/ramlizer/api/live` | `{}` or `{ "id" }` | Compare files with their `source` without writing them. JSON only |
| `POST` | `/ramlizer/api/pull` | `{}` or `{ "id" }` | Pull the configured `source` into the file and reload. Returns a result per file and the new state. JSON only |
| `GET` | `/ramlizer/api/log?since=<id>` | – | Mock requests received after `id` (`entries`), and the newest id (`lastId`). A `lastId` lower than your `since` means ramlizer has restarted |

The original `POST /ramlizer` endpoint described above is unchanged.

The admin interface and API have no authentication, so only run ramlizer on networks you trust.

#### Who can call the admin API

So that other websites open in your browser can't use it, the admin page and API (including `POST /ramlizer`) only answer:

- requests addressed to `localhost` or an IP address,
- from pages on `localhost`, from the admin page itself, or from clients that send no `Origin` (such as `curl` and test runners).

Anything else gets a `403`. If you reach ramlizer by another host name (a Docker service name, for example) or call the admin API from a page on another origin, allow it with `--allow-origin`, or `allowOrigins` when embedding.

Mock routes are not restricted: apps on any origin can call them.

#### Multiple RAML files

If you add multiple files to the target RAML folder, Ramlizer will process them all and create multiple end-points from your files.

Literal routes take precedence over templated ones, so `/users/me` is served even when `/users/{id}` is declared first or in another file.

#### RAML specification support

Ramlizer supports RAML 1.0 specifications and provides backwards compatibility with RAML 0.8:
- **RAML 1.0 Data Types (`types:`)**: Reusable data models, type inheritance, array types (`type: Item[]`), union types, and property constraints. Examples and properties defined on types are automatically resolved and served.
- **Multiple & Single Examples**: Supports both named `examples:` (maps or lists) and single `example:` / `structuredExample` declarations on endpoints and custom types.
- **Auto-generated Mock Payloads**: When no explicit example is provided, Ramlizer synthesizes realistic mock responses from property declarations (handling strings, numbers, booleans, arrays, nested types, and enums).
- **RAML 0.8 Compatibility**: Supports legacy `#%RAML 0.8` specifications with `schemas:` and JSON examples.

#### Included Examples

The `example_raml/` folder contains ready-to-run specifications demonstrating these features:
- `example_login.raml`: RAML 1.0 endpoint with multiple named response examples (`badUsername`, `badPassword`).
- `example_logout.raml`: RAML 1.0 endpoint showing default response codes and example switching.
- `example_users.raml`: RAML 1.0 Data Types (`types:`), type inheritance (`AdminUser` extending `BaseUser`), type-level named examples (`CustomerUser` with `goldMember` and `silverMember`), array payloads (`Product[]`), and synthesized mock responses (`Product`).
- `example_legacy.raml`: Legacy RAML 0.8 specification with JSON Schema and example response running alongside RAML 1.0 files.

Run them live with:

```bash
npm run example
```

#### Script options

_--folder_

This option sets the destination folder where the Ramlizer script will look for RAML files.

_--config_

This option sets the JSON file that says where RAML files are pulled from. By default this is `ramlizer.config.json` in the RAML folder, if there is one.

_--port_

This option sets the port Ramlizer will use. By default this is '8080'. Use `0` to let the operating system pick a free port.

_--endpoint_

This option sets the endpoint Ramlizer will use for its endpoint. By default this is 'ramlizer'.

_--allow-origin_

An extra origin (`http://devbox:3000`) or host name (`devbox`, any port) that may use the admin page and API. Repeat it for more than one. `*` turns the checks off.

_--no-ui_

Don't serve the graphical admin interface. The admin API is still available.

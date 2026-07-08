# @geektr/vue-fetch-event-source

Vue composable for Server-Sent Events with a `useEventSource`-compatible API, powered by [`@microsoft/fetch-event-source`](https://github.com/Azure/fetch-event-source).

Enables POST requests, custom headers, and custom `fetch` implementations — features not available with the native `EventSource` API.

## Install

```bash
pnpm add @geektr/vue-fetch-event-source
```

## Usage

```ts
import { useFetchEventSource } from '@geektr/vue-fetch-event-source'

const { data, event, status, error, close, open } = useFetchEventSource(
  '/api/sse',
  ['chat', 'notification'], // named events to listen for
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'hello' }),
  },
)
```

### With custom fetch

```ts
const { data, status } = useFetchEventSource('/api/sse', [], {
  fetch: myCustomFetch,
  credentials: 'include',
})
```

### Manual connect

```ts
const { data, open } = useFetchEventSource('/api/sse', [], {
  immediate: false,
})

// Connect later
open()
```

## Differences from `@vueuse/core` `useEventSource`

| Feature | `useEventSource` | `useFetchEventSource` |
|---|---|---|
| Underlying API | `EventSource` | `fetch` |
| POST / custom headers | No | Yes |
| Custom fetch | No | Yes (`fetch` option) |
| Connection instance | `eventSource: ShallowRef<EventSource>` | `controller: ShallowRef<AbortController>` |
| Error type | `ShallowRef<Event>` | `ShallowRef<unknown>` |
| `autoReconnect` default | `false` | `true` (infinite, 1s delay) |
| `openWhenHidden` default | N/A | `true` (keeps connection alive when tab hidden) |
| `withCredentials` | Supported | Use `credentials: 'include'` (standard `RequestInit`) |

## Options

All options from `UseEventSourceOptions` (except `autoReconnect` and `withCredentials`) and `FetchEventSourceInit` (except `signal`, `onmessage`, `onclose`, `onerror`) are merged into a flat object.

### `autoReconnect`

```ts
// Default: true (infinite retries, 1s delay)
autoReconnect?: boolean | {
  retries?: number | (() => boolean) // default: -1 (infinite)
  delay?: number                      // default: 1000
  onFailed?: () => void
}
```

### `openWhenHidden`

Default: `true`. Set to `false` to abort connection when the page becomes hidden (like `EventSource` default behavior in some browsers).

## Return

Same as `useEventSource` except:

- `controller` (`ShallowRef<AbortController | null>`) replaces `eventSource`
- `error` is `ShallowRef<unknown>` instead of `ShallowRef<Event>`

## License

MIT

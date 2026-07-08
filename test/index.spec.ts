import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useFetchEventSource, SseResponseError } from '../src/index'

function createStreamController() {
  let controller: ReadableStreamDefaultController<Uint8Array>
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })

  return {
    stream,
    send(data: string) {
      controller.enqueue(encoder.encode(data))
    },
    close() {
      controller.close()
    },
    error(err: Error) {
      controller.error(err)
    },
  }
}

function sseResponse(ctrl: ReturnType<typeof createStreamController>) {
  return new Response(ctrl.stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

function mountWith(composable: () => any) {
  let result: any
  const wrapper = mount(
    defineComponent({
      setup() {
        result = composable()
        return () => h('div')
      },
    }),
  )
  return { result, wrapper }
}

describe('useFetchEventSource', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('receives unnamed message', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('data: hello\n\n')
    await nextTick()

    expect(result.status.value).toBe('OPEN')
    expect(result.data.value).toBe('hello')
    expect(result.event.value).toBeNull()

    ctrl.close()
    wrapper.unmount()
  })

  it('handles named events in events list', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', ['chat'], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('event: chat\ndata: world\n\n')
    await nextTick()

    expect(result.status.value).toBe('OPEN')
    expect(result.event.value).toBe('chat')
    expect(result.data.value).toBe('world')

    ctrl.close()
    wrapper.unmount()
  })

  it('updates lastEventId', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('id: abc123\ndata: hello\n\n')
    await nextTick()

    expect(result.lastEventId.value).toBe('abc123')

    ctrl.close()
    wrapper.unmount()
  })

  it('applies serializer.read', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
        serializer: {
          read: (v?: string) => JSON.parse(v ?? '{}'),
        },
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('data: {"count":1}\n\n')
    await nextTick()

    expect(result.data.value).toEqual({ count: 1 })

    ctrl.close()
    wrapper.unmount()
  })

  it('close() then open() reconnects', async () => {
    const ctrl1 = createStreamController()
    const fetchMock = vi.fn().mockImplementationOnce(() =>
      Promise.resolve(sseResponse(ctrl1)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.status.value).toBe('OPEN')

    result.close()
    await nextTick()
    expect(result.status.value).toBe('CLOSED')

    const ctrl2 = createStreamController()
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(sseResponse(ctrl2)),
    )

    result.open()
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.status.value).toBe('OPEN')

    ctrl2.send('data: world\n\n')
    await nextTick()
    expect(result.data.value).toBe('world')

    ctrl2.close()
    wrapper.unmount()
  })

  it('fetch error with autoReconnect: false stops retrying', async () => {
    const error = new Error('network error')
    const fetchMock = vi.fn().mockRejectedValue(error)

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        autoReconnect: false,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(result.status.value).toBe('CLOSED')
    expect(result.error.value).toBe(error)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('default autoReconnect retries on failure', async () => {
    const error = new Error('network error')
    const ctrl = createStreamController()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl)))

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1000)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1000)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.status.value).toBe('OPEN')

    ctrl.send('data: recovered\n\n')
    await nextTick()
    expect(result.data.value).toBe('recovered')

    ctrl.close()
    wrapper.unmount()
  })

  it('autoReconnect with retries/delay/onFailed', async () => {
    const error = new Error('persistent error')
    const onFailed = vi.fn()
    const fetchMock = vi.fn().mockRejectedValue(error)

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        autoReconnect: { retries: 2, delay: 10, onFailed },
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(3)

    await nextTick()
    await nextTick()
    expect(onFailed).toHaveBeenCalled()
    expect(result.status.value).toBe('CLOSED')
    expect(result.error.value).toBe(error)

    wrapper.unmount()
  })

  it('passes POST method and custom headers to fetch', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        method: 'POST',
        headers: { Authorization: 'Bearer token', 'X-Custom': 'value' },
        body: JSON.stringify({ query: 'test' }),
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledWith(
      'http://test.com/sse',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer token',
          'X-Custom': 'value',
        }),
        body: JSON.stringify({ query: 'test' }),
      }),
    )

    ctrl.close()
    wrapper.unmount()
  })

  it('immediate: false delays connection until open()', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: false,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await nextTick()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.status.value).toBe('CLOSED')

    result.open()
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.status.value).toBe('OPEN')

    ctrl.send('data: delayed\n\n')
    await nextTick()
    expect(result.data.value).toBe('delayed')

    ctrl.close()
    wrapper.unmount()
  })

  it('skips named events not in events list', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', ['chat'], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('event: private\ndata: secret\n\n')
    await nextTick()

    expect(result.event.value).toBeNull()
    expect(result.data.value).toBeNull()

    ctrl.send('event: message\ndata: public\n\n')
    await nextTick()

    expect(result.event.value).toBeNull()
    expect(result.data.value).toBe('public')

    ctrl.close()
    wrapper.unmount()
  })

  it('ignores empty lastEventId', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('data: hello\n\n')
    await nextTick()

    expect(result.lastEventId.value).toBeNull()

    ctrl.close()
    wrapper.unmount()
  })

  it('sets controller during active connection', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    expect(result.controller.value).toBeInstanceOf(AbortController)

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(result.controller.value).toBeInstanceOf(AbortController)

    result.close()
    await nextTick()
    expect(result.controller.value).toBeNull()

    wrapper.unmount()
  })

  // ── Module A: onEvent callback ──

  it('onEvent receives all events from a single chunk in order', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )
    const received: any[] = []

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        onEvent: msg => received.push({ ...msg }),
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('data: a\n\ndata: b\n\ndata: c\n\n')
    await nextTick()

    expect(received).toHaveLength(3)
    expect(received[0].data).toBe('a')
    expect(received[1].data).toBe('b')
    expect(received[2].data).toBe('c')
    expect(received[0].event).toBeNull()
    expect(result.data.value).toBe('c')

    ctrl.close()
    wrapper.unmount()
  })

  it('onEvent fires for whitelisted named events only', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )
    const received: any[] = []

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', ['chat'], {
        immediate: true,
        onEvent: msg => received.push({ ...msg }),
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('event: private\ndata: secret\n\n')
    await nextTick()
    expect(received).toHaveLength(0)
    expect(result.data.value).toBeNull()

    ctrl.send('event: chat\ndata: hello\n\n')
    await nextTick()
    expect(received).toHaveLength(1)
    expect(received[0].event).toBe('chat')
    expect(received[0].data).toBe('hello')

    ctrl.close()
    wrapper.unmount()
  })

  it('onEvent callback error does not break subsequent events', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let callCount = 0

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        onEvent: () => {
          callCount++
          if (callCount === 1) throw new Error('boom')
        },
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl.send('data: a\n\ndata: b\n\n')
    await nextTick()

    expect(callCount).toBe(2)
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1)
    expect(result.data.value).toBe('b')

    consoleErrorSpy.mockRestore()
    ctrl.close()
    wrapper.unmount()
  })

  // ── Module B: POST reconnect safety ──

  it('POST does not auto-reconnect by default', async () => {
    const error = new Error('network error')
    const fetchMock = vi.fn().mockRejectedValue(error)

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        method: 'POST',
        body: '{"action":"test"}',
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.status.value).toBe('CLOSED')
    expect(result.error.value).toBe(error)

    wrapper.unmount()
  })

  it('POST with explicit autoReconnect does retry', async () => {
    const error = new Error('network error')
    const ctrl = createStreamController()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(error)
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl)))

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        method: 'POST',
        body: '{"action":"test"}',
        autoReconnect: { retries: 1, delay: 10 },
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.status.value).toBe('OPEN')

    ctrl.close()
    wrapper.unmount()
  })

  // ── Module C: Dynamic request parameters ──

  it('reactive body ref sends latest value on open()', async () => {
    const bodyRef = ref('initial')
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: false,
        method: 'POST',
        body: bodyRef,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    bodyRef.value = 'updated'
    result.open()
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledWith(
      'http://test.com/sse',
      expect.objectContaining({ body: 'updated' }),
    )

    ctrl.close()
    wrapper.unmount()
  })

  it('open({ body }) overrides reactive body for that connection', async () => {
    const bodyRef = ref('from-ref')
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: false,
        method: 'POST',
        body: bodyRef,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    result.open({ body: 'from-override' })
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledWith(
      'http://test.com/sse',
      expect.objectContaining({ body: 'from-override' }),
    )

    ctrl.close()
    wrapper.unmount()
  })

  // ── Module D: HTTP error readability ──

  it('404 JSON body → SseResponseError with status/body/message', async () => {
    const errorBody = JSON.stringify({ error: 'not found' })
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(errorBody, {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(result.error.value).toBeInstanceOf(SseResponseError)
    const err = result.error.value as SseResponseError
    expect(err.status).toBe(404)
    expect(err.body).toEqual({ error: 'not found' })
    expect(err.message).toBe('not found')
    expect(result.status.value).toBe('CLOSED')

    wrapper.unmount()
  })

  it('GET with default autoReconnect does not retry on 4xx', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('{"error":"bad request"}', {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(2000)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.status.value).toBe('CLOSED')
    expect(result.error.value).toBeInstanceOf(SseResponseError)

    wrapper.unmount()
  })

  it('500 retries per autoReconnect strategy', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response('{"error":"server"}', {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl)))

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1000)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.status.value).toBe('OPEN')

    ctrl.close()
    wrapper.unmount()
  })

  it('non event-stream content-type throws SseResponseError', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<html>ok</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        autoReconnect: false,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(result.error.value).toBeInstanceOf(SseResponseError)
    const err = result.error.value as SseResponseError
    expect(err.status).toBe(200)
    expect(err.message).toContain('text/event-stream')

    wrapper.unmount()
  })

  // ── Module E: Behavior fixes ──

  it('retried resets on successful connection (flaky reconnect budget)', async () => {
    const ctrl1 = createStreamController()
    const ctrl2 = createStreamController()
    const ctrl3 = createStreamController()
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl1)))
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl2)))
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl3)))

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        autoReconnect: { retries: 1, delay: 10 },
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    // first connect succeeds
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.status.value).toBe('OPEN')

    // stream error → retry 1 of budget 1 → succeeds (retried resets on success)
    ctrl1.error(new Error('connection lost'))
    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.status.value).toBe('OPEN')

    // stream error again → budget reset again → retry succeeds
    ctrl2.error(new Error('connection lost'))
    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.status.value).toBe('OPEN')

    ctrl3.close()
    wrapper.unmount()
  })

  it('reconnect wait period status is CONNECTING', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('fail'))
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl)))

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        autoReconnect: { delay: 100 },
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(result.status.value).toBe('CONNECTING')

    await vi.advanceTimersByTimeAsync(100)
    await nextTick()
    expect(result.status.value).toBe('OPEN')

    ctrl.close()
    wrapper.unmount()
  })

  // ── R1: Self-managed reconnection ──

  it('reconnection uses latest getter headers', async () => {
    let headerCounter = 0
    const ctrl1 = createStreamController()
    const ctrl2 = createStreamController()
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl1)))
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl2)))

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        autoReconnect: { retries: 1, delay: 10 },
        headers: () => ({ 'X-Count': String(++headerCounter) }),
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![1]!.headers!['X-Count']).toBe('1')

    ctrl1.error(new Error('disconnect'))
    await vi.advanceTimersByTimeAsync(10)
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![1]!.headers!['X-Count']).toBe('2')
    expect(result.status.value).toBe('OPEN')

    ctrl2.close()
    wrapper.unmount()
  })

  it('reconnection carries last-event-id header', async () => {
    const ctrl1 = createStreamController()
    const ctrl2 = createStreamController()
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl1)))
      .mockImplementationOnce(() => Promise.resolve(sseResponse(ctrl2)))

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        autoReconnect: { retries: 1, delay: 10 },
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    ctrl1.send('id: evt-42\ndata: hello\n\n')
    await nextTick()
    expect(result.lastEventId.value).toBe('evt-42')

    ctrl1.error(new Error('disconnect'))
    await vi.advanceTimersByTimeAsync(10)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![1]!.headers!['last-event-id']).toBe('evt-42')
    expect(result.status.value).toBe('OPEN')

    ctrl2.close()
    wrapper.unmount()
  })

  // ── R2: Non-transient error condition ──

  it('GET default autoReconnect stops on wrong content-type (200)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<html>ok</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(2000)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.status.value).toBe('CLOSED')
    expect(result.error.value).toBeInstanceOf(SseResponseError)

    wrapper.unmount()
  })

  // ── R4: open({ body: null }) semantics ──

  it('open({ body: null }) sends no body even when option body is set', async () => {
    const bodyRef = ref('from-ref')
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: false,
        method: 'POST',
        body: bodyRef,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    result.open({ body: null })
    await vi.advanceTimersByTimeAsync(0)
    await nextTick()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const callBody = fetchMock.mock.calls[0]![1]!.body
    expect(callBody).toBeUndefined()

    ctrl.close()
    wrapper.unmount()
  })

  // ── R5: close() SSR guard removal ──

  it('close() always aborts and sets status regardless of environment', async () => {
    const ctrl = createStreamController()
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(sseResponse(ctrl)),
    )

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource('http://test.com/sse', [], {
        immediate: true,
        fetch: fetchMock as unknown as typeof fetch,
      }),
    )

    await vi.advanceTimersByTimeAsync(0)
    await nextTick()
    expect(result.status.value).toBe('OPEN')
    expect(result.controller.value).toBeInstanceOf(AbortController)

    result.close()
    await nextTick()

    expect(result.controller.value).toBeNull()
    expect(result.status.value).toBe('CLOSED')

    wrapper.unmount()
  })
})

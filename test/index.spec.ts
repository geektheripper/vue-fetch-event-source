import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { useFetchEventSource } from '../src/index'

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
    expect(result.status.value).toBe('CONNECTING')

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
})

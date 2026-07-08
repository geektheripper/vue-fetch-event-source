import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { serve } from '@hono/node-server'
import { useFetchEventSource } from '../src/index'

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

describe('e2e: hono streaming', () => {
  let server: ReturnType<typeof serve>
  let baseUrl: string
  let flakyCount = 0

  beforeAll(async () => {
    const app = new Hono()

    app.get('/sse', (c) => {
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({ data: 'hello', event: 'chat', id: '1' })
        await stream.sleep(50)
        await stream.writeSSE({ data: 'world' })
        await stream.sleep(60_000)
      })
    })

    app.post('/echo', async (c) => {
      const body = await c.req.json()
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({
          data: JSON.stringify({
            method: c.req.method,
            auth: c.req.header('authorization'),
            body,
          }),
        })
        await stream.sleep(60_000)
      })
    })

    app.get('/json', (c) => {
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({ data: JSON.stringify({ count: 42 }) })
        await stream.sleep(60_000)
      })
    })

    app.get('/flaky', (c) => {
      flakyCount++
      if (flakyCount === 1) {
        return c.text('Internal Server Error', 500)
      }
      return streamSSE(c, async (stream) => {
        await stream.writeSSE({ data: 'recovered' })
        await stream.sleep(60_000)
      })
    })

    server = serve({ fetch: app.fetch, port: 0 }, (info) => {
      baseUrl = `http://localhost:${(info as any).port}`
    })

    await new Promise<void>((resolve) => {
      const check = () => {
        if (baseUrl) resolve()
        else setTimeout(check, 10)
      }
      check()
    })
  })

  afterAll(async () => {
    server?.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('GET SSE: receives named and unnamed messages', async () => {
    const { result, wrapper } = mountWith(() =>
      useFetchEventSource(`${baseUrl}/sse`, ['chat'], {
        fetch: globalThis.fetch,
      }),
    )

    await vi.waitFor(
      () => {
        expect(result.status.value).toBe('OPEN')
      },
      { timeout: 3000 },
    )

    await vi.waitFor(
      () => {
        expect(result.data.value).toBe('hello')
        expect(result.event.value).toBe('chat')
        expect(result.lastEventId.value).toBe('1')
      },
      { timeout: 3000 },
    )

    await vi.waitFor(
      () => {
        expect(result.data.value).toBe('world')
        expect(result.event.value).toBeNull()
      },
      { timeout: 3000 },
    )

    result.close()
    await nextTick()
    expect(result.status.value).toBe('CLOSED')
    wrapper.unmount()
  })

  it('POST + custom header: server receives method, header, body', async () => {
    const { result, wrapper } = mountWith(() =>
      useFetchEventSource(`${baseUrl}/echo`, [], {
        method: 'POST',
        headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'hi' }),
        fetch: globalThis.fetch,
      }),
    )

    await vi.waitFor(
      () => {
        expect(result.status.value).toBe('OPEN')
        expect(result.data.value).toBeTruthy()
      },
      { timeout: 3000 },
    )

    const echo = JSON.parse(result.data.value)
    expect(echo.method).toBe('POST')
    expect(echo.auth).toBe('Bearer test-token')
    expect(echo.body).toEqual({ query: 'hi' })

    result.close()
    wrapper.unmount()
  })

  it('serializer.read: JSON.parse processes server JSON', async () => {
    const { result, wrapper } = mountWith(() =>
      useFetchEventSource(`${baseUrl}/json`, [], {
        fetch: globalThis.fetch,
        serializer: { read: (v?: string) => JSON.parse(v ?? '{}') },
      }),
    )

    await vi.waitFor(
      () => {
        expect(result.status.value).toBe('OPEN')
        expect(result.data.value).toEqual({ count: 42 })
      },
      { timeout: 3000 },
    )

    result.close()
    wrapper.unmount()
  })

  it('autoReconnect: flaky route recovers after 500', async () => {
    flakyCount = 0

    const { result, wrapper } = mountWith(() =>
      useFetchEventSource(`${baseUrl}/flaky`, [], {
        fetch: globalThis.fetch,
      }),
    )

    await vi.waitFor(
      () => {
        expect(result.status.value).toBe('OPEN')
        expect(result.data.value).toBe('recovered')
      },
      { timeout: 5000 },
    )

    expect(flakyCount).toBeGreaterThanOrEqual(2)

    result.close()
    wrapper.unmount()
  })

  it('close() aborts real connection', async () => {
    const { result, wrapper } = mountWith(() =>
      useFetchEventSource(`${baseUrl}/sse`, [], {
        fetch: globalThis.fetch,
      }),
    )

    await vi.waitFor(
      () => {
        expect(result.status.value).toBe('OPEN')
      },
      { timeout: 3000 },
    )

    result.close()
    await nextTick()
    expect(result.status.value).toBe('CLOSED')

    wrapper.unmount()
  })
})

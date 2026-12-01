/** 把 SSE 字节流切成事件。注释行（`: ping`）忽略；多行 data 用换行拼起来。 */
export async function* sseEvents(body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                return;
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
            let at;
            while ((at = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, at);
                buffer = buffer.slice(at + 2);
                let event = 'message';
                let id;
                const data = [];
                for (const line of block.split('\n')) {
                    if (line.startsWith(':'))
                        continue;
                    const colon = line.indexOf(':');
                    const field = colon < 0 ? line : line.slice(0, colon);
                    const val = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
                    if (field === 'event')
                        event = val;
                    else if (field === 'data')
                        data.push(val);
                    else if (field === 'id')
                        id = val;
                }
                if (data.length > 0)
                    yield { event, data: data.join('\n'), ...(id !== undefined ? { id } : {}) };
            }
        }
    }
    finally {
        reader.releaseLock?.();
    }
}

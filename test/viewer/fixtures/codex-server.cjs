const readline = require('node:readline')
const lines = readline.createInterface({ input: process.stdin })
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
lines.on('line', (text) => {
  const r = JSON.parse(text)
  if (r.method === 'initialize') {
    // Exercise framing across stream chunks.
    const reply = JSON.stringify({ id: r.id, result: { userAgent: 'test-codex' } })
    process.stdout.write(reply.slice(0, 8))
    setTimeout(() => process.stdout.write(reply.slice(8) + '\n'), 5)
  } else if (r.method === 'thread/start')
    send({ id: r.id, result: { thread: { id: 'thread-qa' } } })
  else if (r.method === 'turn/start') {
    send({ id: r.id, result: { turn: { id: 'turn-qa' } } })
    send({ method: 'turn/started', params: { threadId: 'thread-qa', turn: { id: 'turn-qa' } } })
    send({
      id: 'tool-request',
      method: 'item/tool/call',
      params: {
        threadId: 'thread-qa',
        turnId: 'turn-qa',
        callId: 'call-qa',
        tool: 'ecubus_app_state',
        arguments: {}
      }
    })
  } else if (r.id === 'tool-request' && r.result) {
    send({ method: 'item/agentMessage/delta', params: { itemId: 'message-qa', delta: '真实状态' } })
    send({
      method: 'item/completed',
      params: { item: { type: 'agentMessage', id: 'message-qa', text: '真实状态已读取' } }
    })
    send({
      method: 'turn/completed',
      params: { threadId: 'thread-qa', turn: { id: 'turn-qa', status: 'completed' } }
    })
  } else if (r.method === 'reject-test')
    send({ id: r.id, error: { code: -32602, message: 'bad params' } })
  else if (r.method === 'crash-test') process.exit(4)
  else if (r.method === 'hang-test') {
    /* deliberately no response */
  }
})

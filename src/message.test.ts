import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDraft, messageParts } from './message.ts'

test('finds the body and keeps forwarded mail and files as attachments', () => {
  const parts = messageParts({
    type: 'multipart/mixed',
    childNodes: [
      {
        type: 'multipart/alternative',
        part: '1',
        childNodes: [
          { type: 'text/plain', part: '1.1' },
          { type: 'text/html', part: '1.2' },
        ],
      },
      {
        type: 'text/plain',
        part: '2',
        disposition: 'attachment',
        dispositionParameters: { filename: 'notes.txt' },
      },
      {
        type: 'message/rfc822',
        part: '3',
        childNodes: [{ type: 'text/plain', part: '3.1' }],
      },
    ],
  })
  assert.equal(parts.text?.part, '1.1')
  assert.equal(parts.html?.part, '1.2')
  assert.deepEqual(
    parts.attachments.map(({ part }) => part),
    ['2', '3'],
  )
})

test('drafts keep Bcc and cannot gain headers from the subject', async () => {
  const raw = String(
    await buildDraft({
      from: 'me@example.com',
      bcc: ['hidden@example.com'],
      subject: 'Hi\r\nX-Injected: yes',
      text: 'Hello',
    }),
  )
  assert.match(raw, /^Bcc: hidden@example\.com/m)
  assert.doesNotMatch(raw, /^X-Injected:/m)
})

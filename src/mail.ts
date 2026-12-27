import { env } from 'cloudflare:workers'
import {
  ImapFlow,
  type FetchMessageObject,
  type MessageAddressObject,
  type SearchObject,
} from 'imapflow'
import type { Env } from './env'
import { buildDraft, htmlToText, messageParts, type Part } from './message'

const config = env as unknown as Env
const MAX_PART_BYTES = 300_000
const MAX_TEXT = 50_000

export class MailError extends Error {}

/** One IMAP login per tool call: Workers cannot keep a socket between requests. */
async function withMail<T>(work: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: config.IMAP_HOST,
    port: 993,
    secure: true,
    auth: { user: config.MAIL_USER, pass: config.MAIL_PASSWORD },
    logger: false,
    connectionTimeout: 15_000,
    socketTimeout: 30_000,
  })
  // A dropped socket also rejects the pending command, which reports it.
  client.on('error', () => {})
  try {
    await client.connect()
    return await work(client)
  } catch (error) {
    if ((error as { authenticationFailed?: boolean }).authenticationFailed)
      throw new MailError(
        'The mail server refused the saved login. The app password may have been deleted.',
      )
    throw error
  } finally {
    client.close()
  }
}

const inFolder = <T>(
  folder: string,
  readOnly: boolean,
  work: (client: ImapFlow) => Promise<T>,
) =>
  withMail(async (client) => {
    const lock = await client.getMailboxLock(folder, { readOnly })
    try {
      return await work(client)
    } finally {
      lock.release()
    }
  })

const addresses = (list?: MessageAddressObject[]) =>
  (list ?? []).map(({ name, address }) =>
    name ? `${name} <${address}>` : (address ?? ''),
  )

const plainAddresses = (list?: MessageAddressObject[]) =>
  (list ?? []).flatMap(({ address }) => (address ? [address] : []))

const summary = (message: FetchMessageObject) => ({
  uid: message.uid,
  date: message.envelope?.date ?? message.internalDate,
  from: addresses(message.envelope?.from),
  to: addresses(message.envelope?.to),
  subject: message.envelope?.subject ?? '',
  unread: !message.flags?.has('\\Seen'),
  starred: message.flags?.has('\\Flagged') ?? false,
  attachments: message.bodyStructure
    ? messageParts(message.bodyStructure).attachments.length
    : 0,
})

export const listFolders = () =>
  withMail(async (client) =>
    (
      await client.list({ statusQuery: { messages: true, unseen: true } })
    ).map(({ path, specialUse, status }) => ({
      folder: path,
      use: specialUse?.replace('\\', ''),
      messages: status?.messages,
      unread: status?.unseen,
    })),
  )

export const searchEmails = (
  folder: string,
  query: SearchObject,
  limit: number,
  beforeUid?: number,
) =>
  inFolder(folder, true, async (client) => {
    const found = await client.search(query, { uid: true })
    if (!found) throw new MailError('The mail server could not run that search.')
    const matches = found
      .filter((uid) => !beforeUid || uid < beforeUid)
      .sort((a, b) => b - a)
    const page = matches.slice(0, limit)
    if (!page.length) return { folder, matches: 0, emails: [] }
    const messages = await client.fetchAll(
      page.join(','),
      { envelope: true, flags: true, internalDate: true, bodyStructure: true },
      { uid: true },
    )
    return {
      folder,
      matches: matches.length,
      nextBeforeUid: matches.length > page.length ? page.at(-1) : undefined,
      emails: messages.sort((a, b) => b.uid - a.uid).map(summary),
    }
  })

const find = async (client: ImapFlow, uid: number) => {
  const message = await client.fetchOne(
    uid,
    {
      envelope: true,
      flags: true,
      internalDate: true,
      bodyStructure: true,
      headers: ['references'],
    },
    { uid: true },
  )
  if (!message)
    throw new MailError(
      `No email with uid ${uid} in this folder. It may have moved; search again.`,
    )
  return message
}

const partText = async (client: ImapFlow, uid: number, part?: Part) => {
  if (!part) return ''
  const { content } = await client.download(uid, part.part, {
    uid: true,
    maxBytes: MAX_PART_BYTES,
  })
  if (!content) return ''
  const chunks: Buffer[] = []
  for await (const chunk of content) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

export const readEmail = (folder: string, uid: number) =>
  inFolder(folder, true, async (client) => {
    const message = await find(client, uid)
    const parts = message.bodyStructure
      ? messageParts(message.bodyStructure)
      : { attachments: [] }
    let used = parts.text
    let body = await partText(client, uid, parts.text)
    // Some senders include an empty plain-text version.
    if (!body.trim() && parts.html) {
      used = parts.html
      body = htmlToText(await partText(client, uid, parts.html))
    }
    return {
      folder,
      ...summary(message),
      cc: addresses(message.envelope?.cc),
      bcc: addresses(message.envelope?.bcc),
      replyTo: addresses(message.envelope?.replyTo),
      attachments: parts.attachments.map(({ filename, type, size }) => ({
        filename,
        type,
        size,
      })),
      truncated:
        body.length > MAX_TEXT || (used?.size ?? 0) > MAX_PART_BYTES,
      body: body.slice(0, MAX_TEXT),
    }
  })

const specialFolder = async (client: ImapFlow, use: string) => {
  const folder = (await client.list()).find(
    ({ specialUse }) => specialUse === `\\${use}`,
  )
  if (!folder) throw new MailError(`This mailbox has no ${use} folder.`)
  return folder.path
}

const saveDraft = async (
  client: ImapFlow,
  folder: string,
  fields: Omit<Parameters<typeof buildDraft>[0], 'from'>,
) => {
  const saved = await client.append(
    folder,
    await buildDraft({ from: config.MAIL_USER, ...fields }),
    ['\\Draft', '\\Seen'],
  )
  if (!saved) throw new MailError('The mail server did not save the draft.')
  return { folder, uid: saved.uid }
}

export type DraftInput = {
  to?: string[]
  cc?: string[]
  bcc?: string[]
  subject?: string
  body: string
}

export const createDraft = ({ body, ...fields }: DraftInput) =>
  withMail(async (client) =>
    saveDraft(client, await specialFolder(client, 'Drafts'), {
      ...fields,
      text: body,
    }),
  )

const threadReferences = (message: FetchMessageObject) =>
  (message.headers?.toString() ?? '').match(/<[^<>\s]+>/g) ?? []

export const createReplyDraft = (
  folder: string,
  uid: number,
  body: string,
  replyAll: boolean,
) =>
  inFolder(folder, true, async (client) => {
    const message = await find(client, uid)
    const { envelope } = message
    const self = config.MAIL_USER.toLowerCase()
    const others = (list: string[]) =>
      list.filter((address) => address.toLowerCase() !== self)
    const sender = plainAddresses(
      envelope?.replyTo?.length ? envelope.replyTo : envelope?.from,
    )
    // Replying to an email you sent goes to its recipients, as mail apps do.
    const ownEmail = !others(sender).length
    const originalTo = others(plainAddresses(envelope?.to))
    const to = [
      ...new Set([
        ...(ownEmail ? [] : sender),
        ...(ownEmail || replyAll ? originalTo : []),
      ]),
    ]
    const cc = replyAll
      ? others(plainAddresses(envelope?.cc)).filter((a) => !to.includes(a))
      : []
    const subject = envelope?.subject ?? ''
    const saved = await saveDraft(
      client,
      await specialFolder(client, 'Drafts'),
      {
        to,
        cc,
        subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
        text: body,
        inReplyTo: envelope?.messageId,
        references: [...threadReferences(message), envelope?.messageId ?? '']
          .join(' ')
          .trim(),
      },
    )
    return { ...saved, to, cc }
  })

export const updateDraft = (uid: number, { body, ...changes }: DraftInput) =>
  withMail(async (client) => {
    const drafts = await specialFolder(client, 'Drafts')
    const trash = await specialFolder(client, 'Trash')
    const lock = await client.getMailboxLock(drafts)
    try {
      const old = await find(client, uid)
      if (
        old.bodyStructure &&
        messageParts(old.bodyStructure).attachments.length
      )
        throw new MailError(
          'This draft has attachments, which would be lost. Edit it in your mail app, or create a new draft.',
        )
      const { envelope } = old
      const saved = await saveDraft(client, drafts, {
        to: changes.to ?? plainAddresses(envelope?.to),
        cc: changes.cc ?? plainAddresses(envelope?.cc),
        bcc: changes.bcc ?? plainAddresses(envelope?.bcc),
        subject: changes.subject ?? envelope?.subject,
        text: body,
        inReplyTo: envelope?.inReplyTo,
        references: threadReferences(old).join(' ') || undefined,
      })
      // IMAP cannot edit in place. The old copy goes to Trash so it can be recovered.
      const moved = await client.messageMove(uid, trash, { uid: true })
      return { ...saved, oldVersion: moved ? 'moved to Trash' : 'still in Drafts' }
    } finally {
      lock.release()
    }
  })

export const flagEmails = (
  folder: string,
  uids: number[],
  { read, starred }: { read?: boolean; starred?: boolean },
) =>
  inFolder(folder, false, async (client) => {
    const range = uids.join(',')
    const set = async (flag: string, on?: boolean) => {
      if (on === undefined) return
      const done = on
        ? await client.messageFlagsAdd(range, [flag], { uid: true })
        : await client.messageFlagsRemove(range, [flag], { uid: true })
      if (!done) throw new MailError('The mail server did not save that change.')
    }
    await set('\\Seen', read)
    await set('\\Flagged', starred)
    return { folder, uids, read, starred }
  })

export const moveEmails = (folder: string, uids: number[], to: string) =>
  inFolder(folder, false, async (client) => {
    const moved = await client.messageMove(uids.join(','), to, { uid: true })
    if (!moved)
      throw new MailError(
        `Nothing was moved. Check that the folder "${to}" exists.`,
      )
    return {
      from: folder,
      to,
      newUids: moved.uidMap ? [...moved.uidMap.values()] : undefined,
    }
  })

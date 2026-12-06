import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { Writable } from 'node:stream'
import { writeEditorCredentials } from './editor-auth.mjs'

if (!stdin.isTTY || !stdout.isTTY) {
    console.error('Откройте setup-editor-password.cmd в обычном окне Windows.')
    process.exitCode = 1
} else {
    let masked = false
    const output = new Writable({
        write(chunk, encoding, done) {
            if (!masked) stdout.write(chunk, encoding)
            done()
        },
    })
    const terminal = createInterface({ input: stdin, output, terminal: true })
    const control = new AbortController()
    terminal.on('SIGINT', () => control.abort())

    async function ask(prompt, hide = false) {
        stdout.write(prompt)
        masked = hide
        try {
            return await terminal.question('', { signal: control.signal })
        } finally {
            masked = false
            if (hide) stdout.write('\n')
        }
    }

    try {
        const username = (await ask('Логин редактора: ')).trim()
        const password = await ask('Пароль редактора (не отображается): ', true)
        const confirmation = await ask('Повторите пароль: ', true)
        if (password !== confirmation) throw new Error('Пароли не совпали.')
        await writeEditorCredentials(dirname(fileURLToPath(import.meta.url)), username, password)
        console.log('Доступ настроен. Откройте локальный редактор.')
    } catch (error) {
        console.error(error.name === 'AbortError' ? 'Настройка отменена.' : error.message)
        process.exitCode = 1
    } finally {
        terminal.close()
    }
}

'use strict'

/**
 * 本地构建入口：等价于 `nest build`（tsconfig.build.json）。
 *
 * 本机 safe-delete 批量删除守卫会拦截 `nest build` / `nest start` 内部清空 dist 的
 * `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 报错，导致 `yarn start` 无法编译。
 * 这里用 TypeScript 编译器 API 自行编译，并复用 `@nestjs/cli` 的 tsconfig paths 钩子，
 * 把 `@/xxx` 别名在产物里改写为相对路径（与 nest build 行为一致），全程不删除 dist。
 */

const path = require('node:path')

const root = path.resolve(__dirname, '..')

function main() {
    const ts = require(require.resolve('typescript', { paths: [root] }))
    const { tsconfigPathsBeforeHookFactory } = require(
        require.resolve('@nestjs/cli/lib/compiler/hooks/tsconfig-paths.hook', { paths: [root] })
    )

    const configPath = path.join(root, 'tsconfig.build.json')
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile)
    if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'))

    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root, undefined, configPath)
    if (parsed.errors.length) {
        throw new Error(parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'))
    }

    const before = tsconfigPathsBeforeHookFactory(parsed.options)
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options })

    const diagnostics = ts.getPreEmitDiagnostics(program)
    if (diagnostics.length) {
        for (const diagnostic of diagnostics) {
            const location =
                diagnostic.file && diagnostic.start !== undefined
                    ? `${diagnostic.file.fileName}(${diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1})`
                    : ''
            process.stderr.write(`${location} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}\n`)
        }
        process.exitCode = 1
        return
    }

    const result = program.emit(undefined, undefined, undefined, undefined, { before: [before] })
    if (result.emitSkipped) {
        process.stderr.write('[build] 编译失败\n')
        process.exitCode = 1
    }
}

if (require.main === module) {
    try {
        main()
    } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
        process.exitCode = 1
    }
}

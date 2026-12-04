const STRIPPED_NATIVE_ENV_KEYS = new Set([
    'gconv_path',
    'developer_dir',
    'toolchains',
    'sdkroot',
    'compiler_path',
    'cpath',
    'c_include_path',
    'cplus_include_path',
    'library_path',
    'cor_enable_profiling',
    'node_options',
    'electron_run_as_node',
    'sslkeylogfile',
    'chrome_log_file',
    'pythonpath',
    'pythonstartup',
    'perl5opt',
    'rubyopt',
    'bash_env',
    'env',
]);

const STRIPPED_NATIVE_ENV_PREFIXES = [
    'dyld_',
    'ld_',
    'complus_',
    'cor_profiler',
    'dotnet_',
];

export function sanitizedNativeEnv(
    extra?: Record<string, string>,
    baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        const lower = key.toLowerCase();
        if (
            STRIPPED_NATIVE_ENV_KEYS.has(lower) ||
            STRIPPED_NATIVE_ENV_PREFIXES.some(prefix => lower.startsWith(prefix))
        ) {
            continue;
        }
        if (value !== undefined) {
            env[key] = value;
        }
    }
    if (extra) {
        for (const [key, value] of Object.entries(extra)) {
            env[key] = value;
        }
    }
    return env;
}

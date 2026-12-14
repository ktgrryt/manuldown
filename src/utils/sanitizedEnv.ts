const STRIPPED_NATIVE_ENV_KEYS = new Set([
    'gconv_path',
    'developer_dir',
    'xcode_developer_dir_path',
    'toolchains',
    'sdkroot',
    'compiler_path',
    'cpath',
    'c_include_path',
    'cplus_include_path',
    'objc_include_path',
    'objcplus_include_path',
    'library_path',
    'lib',
    'devpath',
    'appdomain_manager_asm',
    'appdomain_manager_type',
    'cor_enable_profiling',
    'node_options',
    'node_extra_ca_certs',
    'electron_run_as_node',
    'sslkeylogfile',
    'openssl_conf',
    'openssl_modules',
    'openssl_engines',
    'chrome_log_file',
    'pythonpath',
    'pythonstartup',
    'perl5opt',
    'perl5lib',
    'rubyopt',
    'rubylib',
    'gtk_modules',
    'ladspa_path',
    'lv2_path',
    'frei0r_path',
    'libva_drivers_path',
    'vdpau_driver_path',
    'alsa_config_path',
    'alsa_plugin_dir',
    'bash_env',
    'env',
    'tar_options',
    'unzip',
    'unzipopt',
    'zipinfo',
    'zipinfoopt',
    'ggml_metal_path_resources',
]);

const STRIPPED_NATIVE_ENV_PREFIXES = [
    'dyld_',
    'ld_',
    'complus_',
    'cor_profiler',
    'coreclr_',
    'dotnet_',
    'bash_func_',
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

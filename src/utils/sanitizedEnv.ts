const ALLOWED_NATIVE_ENV_KEYS = new Set([
    // POSIX / cross-platform essentials
    'path',
    'home',
    'user',
    'logname',
    'lang',
    'tz',
    'tmpdir',
    'tmp',
    'temp',
    'term',
    'colorterm',
    'no_color',
    // macOS GUI / CoreFoundation / launchd session context
    '__cf_user_text_encoding',
    'cf_user_text_encoding',
    'securitysessionid',
    'xpc_flags',
    'xpc_service_name',
    // Linux desktop / headless browser / PulseAudio & PipeWire
    'display',
    'wayland_display',
    'xauthority',
    'xdg_runtime_dir',
    'xdg_config_home',
    'xdg_cache_home',
    'xdg_data_home',
    'xdg_session_type',
    'dbus_session_bus_address',
    'pulse_server',
    'pulse_runtime_path',
    'pulse_cookie',
    'pipewire_runtime_dir',
    // Windows system / browser / .NET toolchain paths
    'systemroot',
    'windir',
    'systemdrive',
    'comspec',
    'userprofile',
    'homedrive',
    'homepath',
    'localappdata',
    'appdata',
    'programdata',
    'programfiles',
    'programfiles(x86)',
    'commonprogramfiles',
    'commonprogramfiles(x86)',
    'pathext',
    'os',
    'number_of_processors',
    'processor_architecture',
    'processor_identifier',
    'processor_level',
    'processor_revision',
    'username',
    'userdomain',
    'computername',
]);

const ALLOWED_NATIVE_ENV_PREFIXES = [
    'lc_',
];

/**
 * Build a minimal, allowlist-filtered environment for native child processes
 * (headless Chromium, whisper.cpp, audio capture helpers, system archive/compiler
 * tools) so credentials/API tokens and loader/runtime-injection variables are
 * never inherited from the extension host.
 */
export function sanitizedNativeEnv(
    extra?: Record<string, string>,
    baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        if (value === undefined) {
            continue;
        }
        const lower = key.toLowerCase();
        if (
            ALLOWED_NATIVE_ENV_KEYS.has(lower) ||
            ALLOWED_NATIVE_ENV_PREFIXES.some(prefix => lower.startsWith(prefix))
        ) {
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

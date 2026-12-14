import * as dns from 'dns';
import * as net from 'net';

const BLOCKED_HOSTNAME_SUFFIXES = [
    '.localhost',
    '.local',
    '.internal',
    '.home.arpa',
];

function stripBracketsAndTrailingDots(hostname: string): string {
    let normalized = String(hostname || '').trim().toLowerCase();
    if (normalized.startsWith('[') && normalized.endsWith(']')) {
        normalized = normalized.slice(1, -1);
    }
    const zoneIndex = normalized.indexOf('%');
    if (zoneIndex !== -1) {
        normalized = normalized.slice(0, zoneIndex);
    }
    return normalized.replace(/\.+$/, '');
}

function isPrivateOrReservedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
    if (a === 0) { return true; } // 0.0.0.0/8 "this" network
    if (a === 10) { return true; } // 10.0.0.0/8 RFC 1918
    if (a === 100 && b >= 64 && b <= 127) { return true; } // 100.64.0.0/10 CGNAT
    if (a === 127) { return true; } // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) { return true; } // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) { return true; } // 172.16.0.0/12 RFC 1918
    if (a === 192 && b === 0 && c === 0) { return true; } // 192.0.0.0/24 IETF protocol assignments
    if (a === 192 && b === 0 && c === 2) { return true; } // 192.0.2.0/24 TEST-NET-1
    if (a === 192 && b === 88 && c === 99) { return true; } // 192.88.99.0/24 6to4 relay anycast
    if (a === 192 && b === 168) { return true; } // 192.168.0.0/16 RFC 1918
    if (a === 198 && (b === 18 || b === 19)) { return true; } // 198.18.0.0/15 benchmarking
    if (a === 198 && b === 51 && c === 100) { return true; } // 198.51.100.0/24 TEST-NET-2
    if (a === 203 && b === 0 && c === 113) { return true; } // 203.0.113.0/24 TEST-NET-3
    if (a >= 224) { return true; } // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255
    void d;
    return false;
}

function parseIpv6Groups(address: string): number[] | null {
    const clean = stripBracketsAndTrailingDots(address);
    if (net.isIP(clean) !== 6) {
        return null;
    }

    let working = clean;
    const lastColon = working.lastIndexOf(':');
    let trailingGroups: number[] = [];
    if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
        const ipv4Part = working.slice(lastColon + 1);
        const octets = ipv4Part.split('.').map(part => Number(part));
        if (octets.length !== 4 || octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) {
            return null;
        }
        trailingGroups = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
        working = working.slice(0, lastColon);
    }

    const halves = working.split('::');
    if (halves.length > 2) {
        return null;
    }
    const leftParts = halves[0] ? halves[0].split(':') : [];
    const rightParts = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const leftGroups = leftParts.map(part => Number.parseInt(part, 16));
    const rightGroups = [...rightParts.map(part => Number.parseInt(part, 16)), ...trailingGroups];

    if (
        leftGroups.some(g => !Number.isInteger(g) || g < 0 || g > 0xffff) ||
        rightGroups.some(g => !Number.isInteger(g) || g < 0 || g > 0xffff)
    ) {
        return null;
    }

    if (halves.length === 1) {
        const all = [...leftGroups, ...trailingGroups];
        return all.length === 8 ? all : null;
    }

    const missing = 8 - (leftGroups.length + rightGroups.length);
    if (missing < 1) {
        return null;
    }
    return [...leftGroups, ...Array<number>(missing).fill(0), ...rightGroups];
}

export function isPrivateOrReservedIp(ip: string): boolean {
    const clean = stripBracketsAndTrailingDots(ip);
    const family = net.isIP(clean);
    if (family === 4) {
        const octets = clean.split('.').map(part => Number(part));
        if (octets.length !== 4 || octets.some(o => !Number.isInteger(o) || o < 0 || o > 255)) {
            return true;
        }
        return isPrivateOrReservedIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
    }
    if (family === 6) {
        const groups = parseIpv6Groups(clean);
        if (!groups) {
            return true;
        }
        const isAllZero = groups.every(g => g === 0);
        if (isAllZero) { return true; } // ::/128
        const isLoopback = groups.slice(0, 7).every(g => g === 0) && groups[7] === 1;
        if (isLoopback) { return true; } // ::1/128
        // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96)
        if (groups.slice(0, 5).every(g => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) {
            return isPrivateOrReservedIpv4Octets(
                groups[6] >> 8,
                groups[6] & 0xff,
                groups[7] >> 8,
                groups[7] & 0xff
            );
        }
        // IPv4-translated (::ffff:0:0:0/96)
        if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0xffff && groups[5] === 0) {
            return isPrivateOrReservedIpv4Octets(
                groups[6] >> 8,
                groups[6] & 0xff,
                groups[7] >> 8,
                groups[7] & 0xff
            );
        }
        // Well-known NAT64 prefix (64:ff9b::/96)
        if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
            return isPrivateOrReservedIpv4Octets(
                groups[6] >> 8,
                groups[6] & 0xff,
                groups[7] >> 8,
                groups[7] & 0xff
            );
        }
        // Local-use NAT64 prefix (64:ff9b:1::/48)
        if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) {
            return true;
        }
        // Only allow global unicast IPv6 (2000::/3) minus reserved sub-blocks,
        // plus public IPv4 addresses embedded in well-known translation prefixes.
        if ((groups[0] & 0xe000) !== 0x2000) {
            return true;
        }
        // 6to4 (2002::/16) embeds IPv4 in groups[1..2]
        if (groups[0] === 0x2002) {
            return isPrivateOrReservedIpv4Octets(
                groups[1] >> 8,
                groups[1] & 0xff,
                groups[2] >> 8,
                groups[2] & 0xff
            );
        }
        // Teredo (2001::/32), Port Control Protocol Anycast (2001:1::/32),
        // Benchmarking (2001:2::/48), AMT (2001:3::/32), AS112-v6 (2001:4:112::/48),
        // ORCHID/ORCHIDv2/Drone Remote ID (2001:10::/28, 2001:20::/28, 2001:30::/28),
        // Documentation (2001:db8::/32)
        if (groups[0] === 0x2001) {
            if (groups[1] === 0x0000 || groups[1] === 0x0001 || groups[1] === 0x0003) {
                return true;
            }
            if (groups[1] === 0x0002 && groups[2] === 0x0000) {
                return true;
            }
            if (groups[1] === 0x0004 && groups[2] === 0x0112) {
                return true;
            }
            const upper12 = groups[1] & 0xfff0;
            if (upper12 === 0x0010 || upper12 === 0x0020 || upper12 === 0x0030) {
                return true;
            }
            if (groups[1] === 0x0db8) {
                return true;
            }
        }
        // Documentation (3fff::/20, RFC 9637)
        if (groups[0] === 0x3fff && (groups[1] & 0xf000) === 0x0000) {
            return true;
        }
        return false;
    }
    return true;
}

export function isBlockedRemoteHostname(hostname: string): boolean {
    const clean = stripBracketsAndTrailingDots(hostname);
    if (!clean) {
        return true;
    }
    if (clean === 'localhost' || BLOCKED_HOSTNAME_SUFFIXES.some(suffix => clean.endsWith(suffix))) {
        return true;
    }
    if (net.isIP(clean) !== 0) {
        return isPrivateOrReservedIp(clean);
    }
    return false;
}

export function validateRemoteImageUrl(rawUrl: string, options: { httpsOnly?: boolean } = {}): URL {
    const httpsOnly = options.httpsOnly !== false;
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('Invalid remote image URL.');
    }
    const protocol = parsed.protocol.toLowerCase();
    if (httpsOnly ? protocol !== 'https:' : (protocol !== 'https:' && protocol !== 'http:')) {
        throw new Error(
            httpsOnly
                ? 'Only HTTPS image URLs are allowed.'
                : 'Only HTTP and HTTPS image URLs are allowed.'
        );
    }
    if (parsed.username || parsed.password) {
        throw new Error('Remote image URLs must not contain embedded credentials.');
    }
    if (isBlockedRemoteHostname(parsed.hostname)) {
        throw new Error('Remote image requests to local or private network addresses are blocked.');
    }
    return parsed;
}

export async function defaultResolveRemoteHostAddresses(hostname: string): Promise<string[]> {
    const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    return records.map(record => record.address);
}

export async function assertSafeRemoteImageHost(
    url: URL,
    resolveHost: (hostname: string) => Promise<string[]> = defaultResolveRemoteHostAddresses
): Promise<string[]> {
    const host = stripBracketsAndTrailingDots(url.hostname);
    if (isBlockedRemoteHostname(host)) {
        throw new Error('Remote image requests to local or private network addresses are blocked.');
    }
    if (net.isIP(host) !== 0) {
        return [host];
    }
    let addresses: string[];
    try {
        addresses = await resolveHost(host);
    } catch {
        throw new Error('Could not resolve the remote image host.');
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
        throw new Error('Could not resolve the remote image host.');
    }
    const validated: string[] = [];
    for (const address of addresses) {
        if (typeof address !== 'string') {
            throw new Error('Remote image requests to local or private network addresses are blocked.');
        }
        const cleanAddress = stripBracketsAndTrailingDots(address);
        if (net.isIP(cleanAddress) === 0 || isPrivateOrReservedIp(cleanAddress)) {
            throw new Error('Remote image requests to local or private network addresses are blocked.');
        }
        validated.push(cleanAddress);
    }
    return validated;
}

export function createPinnedRemoteImageLookup(
    expectedHostname: string,
    validatedAddresses: readonly string[]
): net.LookupFunction {
    const normalizedExpected = stripBracketsAndTrailingDots(expectedHostname);
    const records: dns.LookupAddress[] = [];
    for (const rawAddress of validatedAddresses) {
        const cleanAddress = stripBracketsAndTrailingDots(rawAddress);
        const family = net.isIP(cleanAddress);
        if (family === 0 || isPrivateOrReservedIp(cleanAddress)) {
            throw new Error('Remote image requests to local or private network addresses are blocked.');
        }
        records.push({ address: cleanAddress, family });
    }
    if (records.length === 0) {
        throw new Error('Could not resolve the remote image host.');
    }

    return (
        hostname: string,
        options: dns.LookupOptions,
        callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
    ): void => {
        const requested = stripBracketsAndTrailingDots(hostname);
        if (requested !== normalizedExpected) {
            callback(new Error('Unexpected DNS lookup hostname for pinned remote image request.'), '');
            return;
        }
        const requestedFamily = options && (options.family === 4 || options.family === 6) ? options.family : 0;
        const matching = requestedFamily
            ? records.filter(record => record.family === requestedFamily)
            : records;
        if (matching.length === 0) {
            const error = Object.assign(
                new Error(`No validated IPv${requestedFamily} address available for remote image host.`),
                { code: 'ENOTFOUND' }
            );
            callback(error, '');
            return;
        }
        if (options && options.all) {
            callback(null, matching.map(record => ({ address: record.address, family: record.family })));
            return;
        }
        callback(null, matching[0].address, matching[0].family);
    };
}

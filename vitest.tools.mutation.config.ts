import { defineConfig } from 'vitest/config';

export default defineConfig({
    root: 'tools',
    test: {
        include: [
            'cast-bridge/__tests__/advertisement.test.ts',
            'cast-bridge/__tests__/castMessage.test.ts',
            'cast-bridge/__tests__/device.test.ts',
            'cast-bridge/__tests__/deviceAuth.test.ts',
            'cast-bridge/__tests__/dns.test.ts',
            'cast-bridge/__tests__/frames.test.ts',
            'cast-bridge/__tests__/mdnsResponder.test.ts',
            'cast-bridge/__tests__/protobuf.test.ts',
            'cast-bridge/__tests__/wire.fuzz.test.ts',
            'cast-bridge/__tests__/wireLaws.property.test.ts'
        ]
    }
});

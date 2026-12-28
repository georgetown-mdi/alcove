/**
 * A loopback port that refuses a connection, TCP or UDP, for a test that dials
 * an address nothing answers. A port a test binds and releases does not do:
 * the system may hand it to the next listener, whose silence the test then
 * waits on. This one is below the range Linux, macOS, and Windows assign from
 * by default, and `fetch` dials it, where it refuses port 1 as a bad port.
 */
export const REFUSED_LOOPBACK_PORT = 2;

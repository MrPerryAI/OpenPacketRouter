// How a port's state is drawn and named, and a phone's address in words. Pure (no DOM), so Node can import it.
const CROSS = "M-2 -2L2 2M2 -2L-2 2", BAR = "M-2.2 0H2.2";
/** The mark inside a port light. Cross: blocked (rapid spanning tree calls it discarding) or down; bar: listening, learning or unplugged; none: forwarding. */
export const PORT_GLYPH = {blocking: CROSS, blocked: CROSS, discarding: CROSS, fault: CROSS, listening: BAR, learning: BAR, down: BAR};
const WORDS = {blocking: "blocked", discarding: "blocked", admin: "shut down (administratively)", down: "down (cable unplugged)"};
export const portWords = state => WORDS[state] || state;
/** An IP phone has no address to type: `status` is what the running phone reports (engine/src/phone.js). */
export const phoneAddressText = status => `This phone gets its address by DHCP. It has ${status?.ip ? `${status.ip}/${status.prefix}` : "none yet"}.`;

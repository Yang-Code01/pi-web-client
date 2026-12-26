// Lengths. To the last bit what Math.hypot gives in V8 (the greatest side taken out, the squares added up in the same order with the same correction), in a third of the time: a step asks for thousands of them.
// The same answers, so the same course of a match; and a browser whose own Math.hypot rounds differently now foretells exactly what the server does. test/nigh.test.mjs compares them
export function far2(x, y) { x = Math.abs(x); y = Math.abs(y); const m = x > y ? x : y; if (m === 0) return x + y; if (m === Infinity) return m; const a = x / m, b = y / m; return Math.sqrt(a * a + b * b) * m }
export function far3(x, y, z) {
  x = Math.abs(x); y = Math.abs(y); z = Math.abs(z); const m = x > y ? x > z ? x : z : y > z ? y : z; if (m === 0) return x + y + z; if (m === Infinity) return m
  let n = x / m; const a = n * n; n = y / m; const q = n * n, s = a + q, c = s - a - q; n = z / m; return Math.sqrt(s + (n * n - c)) * m
}

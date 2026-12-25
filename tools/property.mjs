/**
 * 零依赖的种子 property 测试小工具（截屏/随手问 property 计划）。
 *
 * 所有生成都由固定 seed 驱动：同一个 seed 永远得到同一串输入，CI 不会随机翻车；
 * 失败时把 `seed` / `run` / `value` 一起带出来，复制回测试就能重放。
 * 只提供最小组合子（int / bool / string / array / oneOf / option / tuple），
 * 不引入 fast-check 之类的依赖，也不做自动 shrinking（首批失败值先原样打印）。
 */

/** 多播 32 位 PRNG（mulberry32）：同一 seed 线性重复，跨平台整数运算结果一致。 */
export function makeRng(seed) {
  let state = Number(seed) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = {
    seed: Number(seed) >>> 0,
    next,
    /** 闭区间 [min, max] 的整数。 */
    int(min, max) {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new RangeError(`makeRng.int: 参数不合法 ${min}..${max}`);
      }
      return min + Math.floor(next() * (max - min + 1));
    },
    bool(probability = 0.5) {
      return next() < probability;
    },
    pick(list) {
      const size = typeof list === "string" ? list.length : Array.isArray(list) ? list.length : 0;
      if (size === 0) throw new RangeError("makeRng.pick: 空列表");
      return list[rng.int(0, size - 1)];
    },
    /** 不修改入参的 Fisher-Yates 洗牌。 */
    shuffle(list) {
      const out = [...list];
      for (let i = out.length - 1; i > 0; i -= 1) {
        const j = rng.int(0, i);
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
    string(chars, minLength = 0, maxLength = 12) {
      if (!chars || !chars.length) throw new RangeError("makeRng.string: 字符集为空");
      const length = rng.int(minLength, maxLength);
      let out = "";
      for (let i = 0; i < length; i += 1) out += rng.pick(chars);
      return out;
    },
  };
  return rng;
}

/**
 * 生成器都是 `(rng) => value` 的纯函数；组合子只负责按 rng 拼值，不持有外部可变状态。
 */
export const gen = {
  constant: (value) => () => value,
  int: (min, max) => (rng) => rng.int(min, max),
  bool:
    (probability = 0.5) =>
    (rng) =>
      rng.bool(probability),
  string:
    (chars, minLength = 0, maxLength = 12) =>
    (rng) =>
      rng.string(chars, minLength, maxLength),
  oneOf: (...gens) => {
    if (!gens.length) throw new RangeError("gen.oneOf: 至少需要一个生成器");
    return (rng) => rng.pick(gens)(rng);
  },
  array:
    (itemGen, minLength = 0, maxLength = 5) =>
    (rng) => {
      const length = rng.int(minLength, maxLength);
      const out = [];
      for (let i = 0; i < length; i += 1) out.push(itemGen(rng));
      return out;
    },
  option: (innerGen) => (rng) => (rng.bool() ? innerGen(rng) : null),
  tuple:
    (...gens) =>
    (rng) =>
      gens.map((itemGen) => itemGen(rng)),
  /** 有限深度的 JSON 值（对象键从 keyGen 取）。 */
  json: (depth = 2, keyGen = gen.string("abcdef", 1, 4)) => {
    const leaf = gen.oneOf(gen.constant(null), gen.bool(), gen.int(-50, 50), gen.string("aZ09 _+-:", 0, 8));
    if (depth <= 0) return leaf;
    const child = (r) => jsonAt(r, depth - 1, keyGen);
    return (rng) => jsonAt(rng, depth, keyGen);
    function jsonAt(rng, d, kg) {
      if (d <= 0 || rng.bool(0.55)) return leaf(rng);
      if (rng.bool()) return gen.array(child, 0, 4)(rng);
      const out = {};
      const n = rng.int(0, 4);
      for (let i = 0; i < n; i += 1) out[kg(rng)] = jsonAt(rng, d - 1, kg);
      return out;
    }
  },
};

export const DEFAULT_SEEDS = Object.freeze([0x5eed1234, 0xc0ffee42, 0x0badf00d]);

/**
 * 跑一条 property：每个 seed 跑 `runs` 次。predicate 返回 false 或抛错即失败；
 * 返回 `{ok:true,runs}` 或 `{ok:false,seed,run,value,error}`（value 可 JSON 化时打印）。
 */
export function forAll(config, generator, predicate) {
  const seeds = Array.isArray(config?.seeds) ? config.seeds : DEFAULT_SEEDS;
  const runs = Number.isInteger(config?.runs) ? config.runs : 150;
  let total = 0;
  for (const seed of seeds) {
    const rng = makeRng(seed);
    for (let run = 0; run < runs; run += 1) {
      const value = generator(rng);
      total += 1;
      try {
        const result = predicate(value, { seed, run });
        if (result === false) return { ok: false, seed, run, value, error: null };
      } catch (err) {
        return { ok: false, seed, run, value, error: err };
      }
    }
  }
  return { ok: true, runs: total };
}

/** 失败描述：包含可复制的 seed / run / value，断言消息里直接给出。 */
export function describeFailure(label, result) {
  if (result.ok) return `${label}: ok`;
  let rendered;
  try {
    rendered = JSON.stringify(result.value);
  } catch {
    rendered = String(result.value);
  }
  if (rendered && rendered.length > 2000) rendered = `${rendered.slice(0, 2000)}…`;
  return `${label}: seed=${result.seed} run=${result.run} value=${rendered}${
    result.error ? `\n${result.error.stack ?? result.error}` : ""
  }`;
}

/** node:test + assert 的薄封装：失败直接带上可重放的 seed/run。 */
export function assertProperty(assert, label, config, generator, predicate) {
  const result = forAll(config, generator, predicate);
  assert.equal(result.ok, true, describeFailure(label, result));
}

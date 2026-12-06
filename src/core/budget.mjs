import { join } from "node:path";
import { getPaths } from "../lib/paths.mjs";
import { readJson, writeJsonAtomic } from "../lib/storage.mjs";

function getTodayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function getDailyFile(dateKey = getTodayKey()) {
  const { stateDir } = getPaths();
  return join(stateDir, `daily-${dateKey}.json`);
}

export function getDailySummary(dateKey = getTodayKey()) {
  const file = getDailyFile(dateKey);
  const data = readJson(file, null);
  return (
    data || {
      date: dateKey,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalTokens: 0,
      estimatedUsd: 0,
      sessions: {},
      updatedAt: null,
    }
  );
}

export function recordSessionUsage(sessionId, metrics = {}, dateKey = getTodayKey()) {
  if (!sessionId) return getDailySummary(dateKey);
  const file = getDailyFile(dateKey);
  const summary = getDailySummary(dateKey);

  const prev = summary.sessions[sessionId] || {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    estimatedUsd: 0,
  };

  const nextInput = Math.max(prev.inputTokens, Number(metrics.totalInputTokens || 0));
  const nextOutput = Math.max(prev.outputTokens, Number(metrics.totalOutputTokens || 0));
  const nextCache = Math.max(prev.cacheReadTokens, Number(metrics.cacheReadTokens || 0));
  const nextUsd = Math.max(prev.estimatedUsd, Number(metrics.totalUsd || 0));

  summary.sessions[sessionId] = {
    inputTokens: nextInput,
    outputTokens: nextOutput,
    cacheReadTokens: nextCache,
    estimatedUsd: nextUsd,
    updatedAt: new Date().toISOString(),
  };

  let sumIn = 0;
  let sumOut = 0;
  let sumCache = 0;
  let sumUsd = 0;
  for (const s of Object.values(summary.sessions)) {
    sumIn += Number(s.inputTokens || 0);
    sumOut += Number(s.outputTokens || 0);
    sumCache += Number(s.cacheReadTokens || 0);
    sumUsd += Number(s.estimatedUsd || 0);
  }

  summary.totalInputTokens = sumIn;
  summary.totalOutputTokens = sumOut;
  summary.totalCacheReadTokens = sumCache;
  summary.totalTokens = sumIn + sumOut;
  summary.estimatedUsd = Number(sumUsd.toFixed(4));
  summary.updatedAt = new Date().toISOString();

  writeJsonAtomic(file, summary);
  return summary;
}

export function extractQuotaSummary(quotaObj) {
  if (!quotaObj || typeof quotaObj !== "object") {
    return { minRemainingPct: null, pools: [] };
  }
  const pools = [];
  let minPct = null;

  for (const [id, info] of Object.entries(quotaObj)) {
    if (!info || typeof info !== "object" || info.disabled) continue;
    let remainingPct = null;
    if (typeof info.remaining_fraction === "number") {
      remainingPct = Math.round(info.remaining_fraction * 1000) / 10;
    } else if (typeof info.remaining_amount === "number") {
      remainingPct = info.remaining_amount;
    }
    if (typeof info.remaining_fraction === "number") {
      if (minPct === null || remainingPct < minPct) {
        minPct = remainingPct;
      }
    }
    pools.push({
      id,
      remainingPct,
      remainingAmount: info.remaining_amount ?? null,
      resetTime: info.reset_time || null,
      resetInSeconds: info.reset_in_seconds ?? null,
    });
  }

  return { minRemainingPct: minPct, pools };
}

export function extractMetricsFromStatusPayload(payload = {}) {
  const cw = payload.context_window || {};
  const cu = cw.current_usage || {};
  const totalInputTokens = Number(cw.total_input_tokens || 0);
  const totalOutputTokens = Number(cw.total_output_tokens || 0);
  const cacheReadTokens = Number(cu.cache_read_input_tokens || 0);
  const currentInput = Number(cu.input_tokens || 0);
  const contextPct = Number(cw.used_percentage || 0);
  const contextSize = Number(cw.context_window_size || 0);

  const denom = currentInput + cacheReadTokens;
  const cacheHitRate = denom > 0 ? Math.round((cacheReadTokens / denom) * 1000) / 1000 : null;
  const quotaSummary = extractQuotaSummary(payload.quota);
  const cost = payload.cost || {};
  const customAgentName = payload.agent?.name || null;

  return {
    totalInputTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    cacheReadTokens,
    contextPct: Math.round(contextPct * 10) / 10,
    contextSize,
    exceeds200k: Boolean(payload.exceeds_200k_tokens),
    cacheHitRate,
    quotaMinRemainingPct: quotaSummary.minRemainingPct,
    quotaPools: quotaSummary.pools,
    totalUsd: typeof cost.total_usd === "number" ? cost.total_usd : null,
    customAgentName,
    customAgentWarning: Boolean(customAgentName && customAgentName !== "default"),
  };
}

export function evaluateBudget(session = {}, liveMetrics = {}, config = {}, dailySummary = null) {
  const budgetCfg = config.budget || {};
  const warnPct = Number(budgetCfg.contextWarnPct ?? 55);
  const critPct = Number(budgetCfg.contextCriticalPct ?? 75);
  const sessionTokenCap = Number(budgetCfg.sessionTokenCap ?? 180000);
  const sessionStepCap = Number(budgetCfg.sessionStepCap ?? 80);
  const dailyTokenCap = Number(budgetCfg.dailyTokenCap ?? 500000);
  const maxLoopErrors = Number(config.guardian?.maxLoopErrors ?? 3);

  const ctxPct = Number(liveMetrics.contextPct ?? session.contextPct ?? 0);
  const sessionTokens = Number(liveMetrics.totalTokens ?? session.totalTokens ?? 0);
  const steps = Number(session.steps || 0);
  const consecutiveErrors = Number(session.consecutiveErrors || 0);
  const customAgentWarning = Boolean(
    budgetCfg.warnCustomAgent4x && (liveMetrics.customAgentWarning || session.customAgentWarning)
  );
  const daily = dailySummary || getDailySummary();

  const recommendations = [];
  let compactLevel = "none";
  let status = "ok";
  let blockReason = null;

  if (ctxPct >= critPct) {
    status = "critical";
    compactLevel = "hard";
    recommendations.push(
      `Kontekst osiągnął ${ctxPct}% (próg krytyczny ${critPct}%). Wykonaj /compact teraz, aby drastycznie zmniejszyć zużycie tokenów.`
    );
  } else if (ctxPct >= warnPct) {
    if (status === "ok") status = "warn";
    compactLevel = "soft";
    recommendations.push(
      `Kontekst zajął ${ctxPct}% (próg ostrzegawczy ${warnPct}%). Rozważ /compact po bieżącym kroku.`
    );
  }

  if (customAgentWarning) {
    if (status === "ok") status = "warn";
    recommendations.push(
      "Używasz custom-agenta — w Antigravity potrafi zużywać ok. 4× więcej limitu na token. Do rutynowych prac lepiej przełączyć na domyślnego agenta."
    );
  }

  const loopDetected = consecutiveErrors >= maxLoopErrors;
  if (loopDetected) {
    status = "critical";
    recommendations.push(
      `Wykryto ${consecutiveErrors} identyczne błędy pod rząd — zatrzymaj pętlę, przeanalizuj log lub cofnij zmiany (/rewind).`
    );
  }

  const sessionCapExceeded =
    (sessionTokenCap > 0 && sessionTokens >= sessionTokenCap) ||
    (sessionStepCap > 0 && steps >= sessionStepCap);
  const dailyCapExceeded = dailyTokenCap > 0 && daily.totalTokens >= dailyTokenCap;

  if (sessionCapExceeded || dailyCapExceeded) {
    status = "exceeded";
    const msg = dailyCapExceeded
      ? `Przekroczono dzienny limit oszczędzania (${daily.totalTokens}/${dailyTokenCap} tokenów).`
      : `Przekroczono limit sesji (${sessionTokens}/${sessionTokenCap} tokenów lub ${steps}/${sessionStepCap} kroków).`;
    recommendations.push(msg);
    if (budgetCfg.hardStopOnCap) {
      blockReason = msg;
    }
  }

  return {
    status,
    contextPct: ctxPct,
    sessionTokens,
    steps,
    dailyTokens: daily.totalTokens,
    dailyTokenCap,
    sessionTokenCap,
    sessionStepCap,
    quotaMinRemainingPct: liveMetrics.quotaMinRemainingPct ?? session.quotaMinRemainingPct ?? null,
    cacheHitRate: liveMetrics.cacheHitRate ?? session.cacheHitRate ?? null,
    shouldCompact: compactLevel !== "none",
    compactLevel,
    loopDetected,
    customAgentWarning,
    hardStop: Boolean(blockReason),
    blockReason,
    recommendations,
  };
}

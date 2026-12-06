export function scoreToGrade(score) {
  if (score >= 95) return "S";
  if (score >= 85) return "A";
  if (score >= 72) return "B";
  if (score >= 58) return "C";
  if (score >= 40) return "D";
  return "F";
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function scoreSession(session = {}, liveMetrics = {}, checklist = []) {
  const s = session || {};
  const m = liveMetrics || {};
  const tasks = Array.isArray(checklist) ? checklist : [];
  const tips = [];

  const editsCount = Number(s.editsCount || 0);
  const commandsCount = Number(s.commandsCount || 0);
  const toolCallsCount = Number(s.toolCallsCount || 0);
  const failedToolsCount = Number(s.failedToolsCount || 0);
  const maxConsecutiveErrors = Number(s.maxConsecutiveErrors || s.consecutiveErrors || 0);
  const safetyBlocks = Number(s.safetyBlocks || 0);
  const snapshotsCount = Number(s.snapshotsCount || 0);
  const steps = Number(s.steps || 0);
  const verification = s.verification || {};
  const verificationRan = Boolean(verification.ran);
  const verificationPassed = Boolean(verification.passed);
  const staleAfterEdit = Boolean(verification.staleAfterEdit);
  const hasActiveError = Boolean(s.activeError);
  const hasCheckpoint = Boolean(s.checkpoint || s.conversationId || s.id);
  const isCompleted = s.status === "completed";

  // 1. Procent wykonania (0..100)
  let progressPct = 0;
  let progressSource = "milestones";

  if (tasks.length > 0) {
    progressSource = "checklist";
    const doneCount = tasks.filter((t) => t.done).length;
    progressPct = Math.round((doneCount / tasks.length) * 100);
  } else {
    if (s.startedAt || steps > 0 || toolCallsCount > 0 || s.lastPrompt) {
      progressPct += 15;
    }
    if (editsCount > 0 || commandsCount > 0 || toolCallsCount > 1) {
      progressPct += 30;
    } else if (toolCallsCount === 1) {
      progressPct += 15;
    }
    if (verificationRan) {
      progressPct += 25;
    }
    if (verificationPassed && !staleAfterEdit) {
      progressPct += 20;
    } else if (verificationPassed && staleAfterEdit) {
      progressPct += 10;
    }
    if (isCompleted && !hasActiveError) {
      progressPct += 10;
    }
    progressPct = clamp(progressPct, 0, 100);
  }

  // 2. Ocena 5 wymiarow (po 0..20 pkt kazdy = max 100 pkt)

  // Wymiar 1: Weryfikacja i Jakosc (0..20)
  let dimVerification = 20;
  if (editsCount === 0) {
    if (verificationRan && verificationPassed) {
      dimVerification = 20;
    } else if (hasActiveError) {
      dimVerification = 12;
      tips.push("Rozwiąż aktywny błąd narzędzia lub polecenia.");
    } else {
      dimVerification = 17;
    }
  } else if (verificationPassed && !staleAfterEdit) {
    dimVerification = 20;
  } else if (verificationPassed && staleAfterEdit) {
    dimVerification = 13;
    tips.push("Wprowadzono zmiany po ostatnich testach — uruchom ponownie testy/lint (+7 pkt).");
  } else if (verificationRan && !verificationPassed) {
    dimVerification = 6;
    tips.push("Ostatnia weryfikacja (test/lint/build) nie przeszła — napraw błędy przed zakończeniem.");
  } else {
    dimVerification = 9;
    tips.push("Brak uruchomionych testów/lintu po edycji plików — zweryfikuj zmiany (+11 pkt).");
  }

  // Wymiar 2: Skutecznosc bez petli (0..20)
  let dimExecution = 20;
  if (failedToolsCount > 0) {
    dimExecution -= Math.min(10, failedToolsCount * 2);
  }
  if (maxConsecutiveErrors >= 3) {
    dimExecution -= 8;
    tips.push("Wykryto pętlę powtarzających się błędów — zmień podejście lub zrób /rewind.");
  } else if (maxConsecutiveErrors === 2) {
    dimExecution -= 4;
    tips.push("Dwa kolejne błędy z rzędu — sprawdź przyczynę zanim ponowisz.");
  }
  dimExecution = clamp(dimExecution, 0, 20);

  // Wymiar 3: Oszczednosc limitow (0..20)
  let dimEfficiency = 20;
  const ctxPct = Number(m.contextPct ?? s.contextPct ?? 0);
  const exceeds200k = Boolean(m.exceeds200k ?? s.exceeds200k);
  const cacheHitRate = m.cacheHitRate ?? s.cacheHitRate;
  const hasCustomAgentWarning = Boolean(m.customAgentWarning ?? s.customAgentWarning);
  const compactedCount = Number(s.compactedCount || 0);

  if (ctxPct >= 85) {
    dimEfficiency -= 8;
    tips.push(`Krytyczne zajęcie kontekstu (${Math.round(ctxPct)}%) — uruchom /compact, aby oszczędzać limity.`);
  } else if (ctxPct >= 70) {
    dimEfficiency -= 5;
    tips.push(`Wysokie użycie kontekstu (${Math.round(ctxPct)}%) — rozważ /compact przy kolejnym kroku.`);
  } else if (ctxPct >= 55) {
    dimEfficiency -= 2;
    tips.push(`Kontekst przekroczył ${Math.round(ctxPct)}% — pilnuj podsumowania (/compact).`);
  }

  if (exceeds200k) {
    dimEfficiency -= 3;
  }
  if (typeof cacheHitRate === "number") {
    if (cacheHitRate >= 0.4) {
      dimEfficiency = Math.min(20, dimEfficiency + 2);
    } else if (Number(m.totalInputTokens || 0) > 30000 && cacheHitRate < 0.1) {
      dimEfficiency -= 2;
      tips.push("Niski cache-hit tokenów — unikaj ciągłego przełączania modeli i katalogów w jednej sesji.");
    }
  }
  if (hasCustomAgentWarning) {
    dimEfficiency -= 2;
    tips.push("Aktywny custom-agent może zużywać nawet 4× więcej limitu (preferuj domyślnego agenta + skille).");
  }
  if (steps > 80 && compactedCount === 0) {
    dimEfficiency -= 3;
    tips.push("Ponad 80 kroków bez /compact — podziel długie zadanie na mniejsze sesje.");
  }
  dimEfficiency = clamp(dimEfficiency, 0, 20);

  // Wymiar 4: Bezpieczenstwo i Higiena (0..20)
  let dimSafety = 20;
  if (editsCount > 0 && snapshotsCount === 0) {
    dimSafety -= 4;
    tips.push("Brak lokalnych snapshotów przed edycją — włącz snapshotBeforeEdit w Strażniku.");
  }
  if (safetyBlocks > 0) {
    dimSafety -= Math.min(12, safetyBlocks * 4);
    tips.push(`Strażnik zablokował ${safetyBlocks} ryzykownych operacji (komenda lub sekret).`);
  }
  dimSafety = clamp(dimSafety, 0, 20);

  // Wymiar 5: Domkniecie celu (0..20)
  let dimCompletion = Math.round((progressPct / 100) * 16);
  if (hasCheckpoint) dimCompletion += 2;
  if (!hasActiveError) dimCompletion += 2;
  dimCompletion = clamp(dimCompletion, 0, 20);

  const score = clamp(
    dimVerification + dimExecution + dimEfficiency + dimSafety + dimCompletion,
    0,
    100
  );
  const grade = scoreToGrade(score);

  return {
    progressPct,
    progressSource,
    score,
    grade,
    breakdown: {
      verification: { label: "Weryfikacja i jakość", points: dimVerification, max: 20 },
      execution: { label: "Skuteczność bez pętli", points: dimExecution, max: 20 },
      efficiency: { label: "Oszczędność limitów", points: dimEfficiency, max: 20 },
      safety: { label: "Bezpieczeństwo i higiena", points: dimSafety, max: 20 },
      completion: { label: "Domknięcie celu", points: dimCompletion, max: 20 },
    },
    tips,
  };
}

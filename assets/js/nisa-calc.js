/* money.nakyason.com - 新NISA 積立・取り崩しシミュレーター
 *
 * 制度の数字（金融庁「NISAを知る」で確認。確認日 2026-12-10）
 *   年間投資枠       つみたて投資枠120万円＋成長投資枠240万円＝360万円
 *   非課税保有限度額 1,800万円（うち成長投資枠は1,200万円）
 * 増え方の計算（金融庁「つみたてシミュレーター」と同じ方法）
 *   月の利回り＝(1＋年率)の12乗根−1。毎月の終わりに積み立てる
 * 税率 20.315%（国税庁 No.1463 ほか）
 *
 * 計算の関数は NisaCalc にまとめてあり、Node.js からも読み込める（検算用）。
 */
(function (root) {
  'use strict';

  const LIMITS = {
    LIFETIME_CAP: 18000000,     // 非課税保有限度額（買った額の合計）
    ANNUAL_CAP: 3600000,        // 年間投資枠の合計
    TSUMITATE_ANNUAL: 1200000,  // つみたて投資枠（年）
    GROWTH_ANNUAL: 2400000,     // 成長投資枠（年）
    GROWTH_LIFETIME: 12000000,  // 成長投資枠の保有限度額
    MONTHLY_MAX: 300000,        // 毎月の積立の上限（360万円÷12）
    INITIAL_MAX: 2400000,       // 最初にまとめて買う額の上限（成長投資枠の年間の枠）
    TAX_RATE: 0.20315,          // 課税口座の税率
  };

  function clamp(v, min, max) {
    const n = Number(v);
    if (Number.isNaN(n)) return min;
    return Math.min(Math.max(n, min), max);
  }

  // 年率（%）を月の利回りに直す
  function monthlyRate(annualRatePct) {
    return Math.pow(1 + annualRatePct / 100, 1 / 12) - 1;
  }

  // 積立の計算。1月に始めたものとして12か月ごとに年間投資枠を数える
  function calcAccumulation(monthly, years, annualRatePct, initial) {
    const r = monthlyRate(annualRatePct);
    const totalMonths = Math.round(years * 12);
    const monthlyAmount = clamp(monthly, 0, LIMITS.MONTHLY_MAX);
    const init = clamp(initial, 0, LIMITS.INITIAL_MAX);

    let principal = init;
    let balance = init;
    let yearUsed = init;          // その年に使った年間投資枠
    let capReachedMonth = null;   // 元本が1,800万円に届いた月
    let annualCut = 0;            // 年間投資枠に届いて積み立てなかった額
    let year1MonthlyTotal = 0;    // 1年目に積み立てた額（まとめて買う額は含めない）

    const monthlyAdds = [];
    const labels = ['開始'];
    const principalSeries = [Math.round(principal / 10000)];
    const gainSeries = [0];

    for (let m = 1; m <= totalMonths; m++) {
      if (m > 1 && (m - 1) % 12 === 0) yearUsed = 0;

      const roomLife = LIMITS.LIFETIME_CAP - principal;
      const roomYear = LIMITS.ANNUAL_CAP - yearUsed;
      const add = Math.max(0, Math.min(monthlyAmount, roomLife, roomYear));
      if (roomYear < monthlyAmount && roomYear <= roomLife) {
        annualCut += monthlyAmount - add;
      }

      balance = balance * (1 + r) + add;
      principal += add;
      yearUsed += add;
      if (m <= 12) year1MonthlyTotal += add;
      monthlyAdds.push(add);

      if (principal >= LIMITS.LIFETIME_CAP && capReachedMonth === null) {
        capReachedMonth = m;
      }

      if (m % 12 === 0) {
        labels.push((m / 12) + '年後');
        principalSeries.push(Math.round(principal / 10000));
        gainSeries.push(Math.max(0, Math.round((balance - principal) / 10000)));
      }
    }

    const gain = Math.max(0, balance - principal);
    return {
      balance,
      principal,
      gain,
      taxSaved: gain * LIMITS.TAX_RATE,
      initial: init,
      capReachedMonth,
      annualCut,
      year1MonthlyTotal,
      monthlyAdds,
      labels,
      principalSeries,
      gainSeries,
    };
  }

  // 毎月決まった額を取り崩すと何か月もつか
  function calcWithdrawalByAmount(startBalance, monthlyWithdraw, annualRatePct) {
    if (startBalance <= 0 || monthlyWithdraw <= 0) {
      return { months: 0, infinite: false, over100: false, totalWithdrawn: 0 };
    }
    const r = monthlyRate(annualRatePct);
    const MAX_MONTHS = 1200; // 100年で打ち切る
    // 月の運用益が取り崩し額以上なら減らない
    if (startBalance * r >= monthlyWithdraw) {
      return { months: MAX_MONTHS, infinite: true, over100: false, totalWithdrawn: monthlyWithdraw * MAX_MONTHS, monthlyGain: startBalance * r };
    }
    let bal = startBalance;
    let months = 0;
    let totalWithdrawn = 0;
    while (bal > 0 && months < MAX_MONTHS) {
      bal = bal * (1 + r);
      const take = Math.min(bal, monthlyWithdraw);
      bal -= take;
      totalWithdrawn += take;
      months++;
      if (bal < 1) break;
    }
    // infinite＝残高が減らない／over100＝減っていくが100年たっても残る
    return { months, infinite: false, over100: months >= MAX_MONTHS && bal >= 1, totalWithdrawn };
  }

  // 決まった年数で使い切るなら毎月いくら受け取れるか
  function calcWithdrawalByYears(startBalance, withdrawYears, annualRatePct) {
    const n = Math.round(withdrawYears * 12);
    if (startBalance <= 0 || n <= 0) return { monthlyReceive: 0, totalReceive: 0 };
    const r = monthlyRate(annualRatePct);
    let monthlyReceive;
    if (r === 0) {
      monthlyReceive = startBalance / n;
    } else {
      monthlyReceive = startBalance * (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
    }
    return { monthlyReceive, totalReceive: monthlyReceive * n };
  }

  const api = {
    LIMITS,
    clamp,
    monthlyRate,
    calcAccumulation,
    calcWithdrawalByAmount,
    calcWithdrawalByYears,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NisaCalc = api;

  if (typeof document === 'undefined') return;

  // ここから下は画面の処理 ----------------------------------------------

  const el = {
    monthlyRange: document.getElementById('monthlyRange'),
    monthlyNum: document.getElementById('monthlyNum'),
    yearsRange: document.getElementById('yearsRange'),
    yearsNum: document.getElementById('yearsNum'),
    rateRange: document.getElementById('rateRange'),
    rateNum: document.getElementById('rateNum'),
    initialRange: document.getElementById('initialRange'),
    initialNum: document.getElementById('initialNum'),

    withdrawToggle: document.getElementById('withdrawToggle'),
    withdrawControls: document.getElementById('withdrawControls'),
    tabByAmount: document.getElementById('tabByAmount'),
    tabByYears: document.getElementById('tabByYears'),
    withdrawAmountGroup: document.getElementById('withdrawAmountGroup'),
    withdrawYearsGroup: document.getElementById('withdrawYearsGroup'),
    withdrawAmountRange: document.getElementById('withdrawAmountRange'),
    withdrawAmountNum: document.getElementById('withdrawAmountNum'),
    withdrawYearsRange: document.getElementById('withdrawYearsRange'),
    withdrawYearsNum: document.getElementById('withdrawYearsNum'),
    withdrawRateRange: document.getElementById('withdrawRateRange'),
    withdrawRateNum: document.getElementById('withdrawRateNum'),

    annualAlert: document.getElementById('annualAlert'),
    capAlert: document.getElementById('capAlert'),
    kpiTotal: document.getElementById('kpiTotal'),
    kpiTotalSub: document.getElementById('kpiTotalSub'),
    kpiPrincipal: document.getElementById('kpiPrincipal'),
    kpiPrincipalSub: document.getElementById('kpiPrincipalSub'),
    kpiGain: document.getElementById('kpiGain'),
    kpiGainSub: document.getElementById('kpiGainSub'),
    kpiTaxSaved: document.getElementById('kpiTaxSaved'),
    withdrawResult: document.getElementById('withdrawResult'),
    withdrawBig: document.getElementById('withdrawBig'),
    withdrawDesc: document.getElementById('withdrawDesc'),
    copyResultBtn: document.getElementById('copyResultBtn'),
    shareXBtn: document.getElementById('shareXBtn'),
  };

  let withdrawMode = 'amount'; // 'amount'＝毎月の額を決める／'years'＝年数を決める
  let chartInstance = null;
  let lastSummaryText = '';

  function formatYen(val) {
    return Math.round(val).toLocaleString('ja-JP') + '円';
  }

  function formatMan(val) {
    const man = Math.round(val / 10000);
    if (man >= 10000) {
      const oku = Math.floor(man / 10000);
      const rest = man % 10000;
      return '約' + oku.toLocaleString('ja-JP') + '億' + (rest > 0 ? rest.toLocaleString('ja-JP') + '万' : '') + '円';
    }
    return '約' + man.toLocaleString('ja-JP') + '万円';
  }

  // 1万円単位で割り切れる額は「約」を付けずに万円で出す
  function formatManExact(val) {
    if (val % 10000 === 0) return (val / 10000).toLocaleString('ja-JP') + '万円';
    return formatYen(val);
  }

  function syncPair(rangeEl, numEl, min, max) {
    rangeEl.addEventListener('input', () => {
      numEl.value = rangeEl.value;
      clearActivePreset();
      recalculate();
    });
    numEl.addEventListener('input', () => {
      // 上限を超える数字は打った時点で上限に直す（下限は欄を離れたときに直す）
      if (numEl.value !== '' && Number(numEl.value) > max) numEl.value = max;
      const val = clamp(numEl.value, min, max);
      rangeEl.value = val;
      clearActivePreset();
      recalculate();
    });
    numEl.addEventListener('blur', () => {
      const val = clamp(numEl.value, min, max);
      numEl.value = val;
      rangeEl.value = val;
      recalculate();
    });
  }

  function clearActivePreset() {
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  }

  function renderChart(res) {
    if (typeof Chart === 'undefined') return; // グラフの部品が読めないときも数字は出す
    const ctx = document.getElementById('nisaChart').getContext('2d');
    if (chartInstance) {
      chartInstance.destroy();
    }
    chartInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: res.labels,
        datasets: [
          {
            label: '元本（万円）',
            data: res.principalSeries,
            backgroundColor: '#1e3a5f',
            borderRadius: 3,
          },
          {
            label: '運用益（万円）',
            data: res.gainSeries,
            backgroundColor: '#10b981',
            borderRadius: 3,
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'bottom',
            labels: { boxWidth: 14, font: { size: 12 } }
          },
          tooltip: {
            callbacks: {
              footer: (items) => {
                const sum = items.reduce((acc, it) => acc + it.parsed.y, 0);
                return '合計：約' + sum.toLocaleString('ja-JP') + '万円';
              }
            }
          }
        },
        scales: {
          x: { stacked: true, grid: { display: false } },
          y: {
            stacked: true,
            ticks: {
              callback: (v) => v.toLocaleString('ja-JP') + '万'
            }
          }
        }
      }
    });
  }

  function recalculate() {
    const monthly = clamp(el.monthlyNum.value, 1000, LIMITS.MONTHLY_MAX);
    const years = Math.round(clamp(el.yearsNum.value, 1, 40));
    const rate = Math.round(clamp(el.rateNum.value, 0.1, 10.0) * 10) / 10;
    const initial = clamp(el.initialNum.value, 0, LIMITS.INITIAL_MAX);

    const res = calcAccumulation(monthly, years, rate, initial);

    // 年間投資枠360万円に届いたときの知らせ
    if (res.annualCut > 0) {
      el.annualAlert.textContent = `【1年目は年360万円まで】まとめて買う額と合わせて年360万円に届くため、1年目の積立は合計${formatManExact(res.year1MonthlyTotal)}までにしています。` + (years >= 2 ? '2年目からは毎月の積立額に戻る計算です。' : '');
      el.annualAlert.classList.add('show');
    } else {
      el.annualAlert.classList.remove('show');
    }

    // 総枠1,800万円に届いたときの知らせ
    if (res.capReachedMonth !== null) {
      const capY = Math.floor(res.capReachedMonth / 12);
      const capM = res.capReachedMonth % 12;
      const reachedLabel = (capY > 0 ? capY + '年' : '') + (capM > 0 ? capM + 'か月' : '');
      el.capAlert.textContent = res.capReachedMonth >= years * 12
        ? `【総枠1,800万円に到達】開始から${reachedLabel}で元本が1,800万円に届きます。`
        : `【総枠1,800万円に到達】開始から${reachedLabel}で元本が1,800万円に届くため、その後は積立を止めて運用だけ続けます。`;
      el.capAlert.classList.add('show');
    } else {
      el.capAlert.classList.remove('show');
    }

    // 結果の数字
    el.kpiTotal.textContent = formatYen(res.balance);
    el.kpiTotalSub.textContent = `${formatMan(res.balance)}（${years}年後・想定年利${rate.toFixed(1)}%）`;

    el.kpiPrincipal.textContent = formatYen(res.principal);
    const pctCap = Math.min(100, (res.principal / LIMITS.LIFETIME_CAP) * 100).toFixed(1);
    el.kpiPrincipalSub.textContent = `総枠1,800万円のうち ${pctCap}% を使用`;

    el.kpiGain.textContent = '+' + formatYen(res.gain);
    const mult = res.principal > 0 ? (res.balance / res.principal).toFixed(2) : '0.00';
    el.kpiGainSub.textContent = `評価額は元本の約 ${mult}倍`;

    el.kpiTaxSaved.textContent = formatYen(res.taxSaved);

    // 取り崩しの試算
    if (el.withdrawToggle.checked) {
      el.withdrawResult.classList.add('show');
      const wRate = Math.round(clamp(el.withdrawRateNum.value, 0, 10.0) * 10) / 10;
      if (withdrawMode === 'amount') {
        const wAmt = clamp(el.withdrawAmountNum.value, 10000, 500000);
        const w = calcWithdrawalByAmount(res.balance, wAmt, wRate);
        if (w.infinite) {
          el.withdrawBig.textContent = '残高が減らない計算です';
          el.withdrawDesc.textContent = `年利${wRate.toFixed(1)}%で運用すると月の想定運用益は${formatMan(w.monthlyGain)}です。毎月の取り崩し額${formatYen(wAmt)}以上になるため試算上は残高が減りません。`;
        } else if (w.over100) {
          el.withdrawBig.textContent = '100年以上もつ計算です';
          el.withdrawDesc.textContent = `毎月${formatYen(wAmt)}を年利${wRate.toFixed(1)}%で運用しながら取り崩した場合の目安です。残高は少しずつ減りますが100年たっても残るため計算を100年で止めています。`;
        } else {
          const wy = Math.floor(w.months / 12);
          const wm = w.months % 12;
          el.withdrawBig.textContent = `約 ${wy > 0 ? wy + '年' : ''}${wm > 0 ? wm + 'か月' : ''} もちます`;
          el.withdrawDesc.textContent = `毎月${formatYen(wAmt)}を年利${wRate.toFixed(1)}%で運用しながら取り崩した場合の目安です（累計受取目安：${formatMan(w.totalWithdrawn)}）。`;
        }
      } else {
        const wYears = Math.round(clamp(el.withdrawYearsNum.value, 5, 50));
        const w = calcWithdrawalByYears(res.balance, wYears, wRate);
        el.withdrawBig.textContent = `毎月 約${formatYen(w.monthlyReceive)} 受け取れます`;
        el.withdrawDesc.textContent = `${formatMan(res.balance)}を年利${wRate.toFixed(1)}%で運用しながら${wYears}年間で均等に取り崩した場合の目安です（累計受取目安：${formatMan(w.totalReceive)}）。`;
      }
    } else {
      el.withdrawResult.classList.remove('show');
    }

    const initialText = res.initial > 0 ? `＋最初に${formatManExact(res.initial)}` : '';
    lastSummaryText =
      `【新NISA試算結果】毎月${monthly.toLocaleString('ja-JP')}円×${years}年${initialText}（想定年利${rate.toFixed(1)}%）\n` +
      `・最終評価額：${formatMan(res.balance)}\n` +
      `・元本の合計：${formatMan(res.principal)}\n` +
      `・非課税メリット目安：${formatMan(res.taxSaved)}（通常課税20.315%との比較）\n` +
      `https://money.nakyason.com/`;

    el.shareXBtn.href = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(lastSummaryText);

    renderChart(res);
  }

  // スライダーと数字の欄をつなぐ
  syncPair(el.monthlyRange, el.monthlyNum, 1000, LIMITS.MONTHLY_MAX);
  syncPair(el.yearsRange, el.yearsNum, 1, 40);
  syncPair(el.rateRange, el.rateNum, 0.1, 10.0);
  syncPair(el.initialRange, el.initialNum, 0, LIMITS.INITIAL_MAX);
  syncPair(el.withdrawAmountRange, el.withdrawAmountNum, 10000, 500000);
  syncPair(el.withdrawYearsRange, el.withdrawYearsNum, 5, 50);
  syncPair(el.withdrawRateRange, el.withdrawRateNum, 0, 10.0);

  // よくある設定のボタン
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      clearActivePreset();
      btn.classList.add('active');
      el.monthlyNum.value = el.monthlyRange.value = btn.dataset.monthly;
      el.yearsNum.value = el.yearsRange.value = btn.dataset.years;
      el.rateNum.value = el.rateRange.value = btn.dataset.rate;
      el.initialNum.value = el.initialRange.value = 0;
      recalculate();
    });
  });

  // 取り崩しの切り替え
  el.withdrawToggle.addEventListener('change', () => {
    el.withdrawControls.style.display = el.withdrawToggle.checked ? 'block' : 'none';
    recalculate();
  });
  el.tabByAmount.addEventListener('click', () => {
    withdrawMode = 'amount';
    el.tabByAmount.classList.add('active');
    el.tabByYears.classList.remove('active');
    el.withdrawAmountGroup.style.display = 'block';
    el.withdrawYearsGroup.style.display = 'none';
    recalculate();
  });
  el.tabByYears.addEventListener('click', () => {
    withdrawMode = 'years';
    el.tabByYears.classList.add('active');
    el.tabByAmount.classList.remove('active');
    el.withdrawAmountGroup.style.display = 'none';
    el.withdrawYearsGroup.style.display = 'block';
    recalculate();
  });

  // 結果をコピー
  el.copyResultBtn.addEventListener('click', () => {
    const orig = '結果をテキストコピー';
    const done = (label) => {
      el.copyResultBtn.textContent = label;
      setTimeout(() => { el.copyResultBtn.textContent = orig; }, 1800);
    };
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      done('コピーできませんでした');
      return;
    }
    navigator.clipboard.writeText(lastSummaryText)
      .then(() => done('結果をコピーしました'))
      .catch(() => done('コピーできませんでした'));
  });

  recalculate();
})(typeof window !== 'undefined' ? window : globalThis);

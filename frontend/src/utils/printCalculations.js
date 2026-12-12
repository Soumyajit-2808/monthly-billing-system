/**
 * printCalculations.js
 *
 * Layout and presentation transformation utilities for Form 1 and Form 2 printable sheets.
 * Does NOT duplicate or re-implement any billing calculation formulas or commodity rates.
 * Strictly consumes authoritative calculation results provided by the backend billing service.
 */

export function getWeekday(dateStr) {
  return new Date(`${dateStr}T00:00:00`).getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
}

function roundToTwo(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

function roundToThree(num) {
  return Math.round((Number(num) + Number.EPSILON) * 1000) / 1000;
}

/**
 * Combines daily user records with the authoritative backend form1Daily ledger.
 * Computes exact daily opening stock for Rice, Dal, and Mustard Oil.
 * Does NOT duplicate or alter billing calculation formulas or commodity rates.
 */
export function mergeForm1DailyRows(records = [], form1Daily = [], initialStock = null) {
  const dailyMap = new Map();
  for (const item of form1Daily) {
    dailyMap.set(item.date, item);
  }

  let prevRiceBal = initialStock ? Number(initialStock.rice || 0) : null;
  let prevDalBal = initialStock ? Number(initialStock.dal || 0) : null;
  let prevOilBal = initialStock ? Number(initialStock.oil || 0) : null;
  let prevSaltBal = initialStock ? Number(initialStock.salt || 0) : null;

  return records.map((rec) => {
    const backendData = dailyMap.get(rec.date) || {};
    const mothers = Number(rec.pregnant_mothers || 0) + Number(rec.lactating_mothers || 0);
    const children =
      Number(rec.boys_6m_3y || 0) +
      Number(rec.girls_6m_3y || 0) +
      Number(rec.boys_3y_6y || 0) +
      Number(rec.girls_3y_6y || 0);

    const riceRec = Number(backendData.riceReceived ?? rec.rice_received ?? 0);
    const riceUsed = Number(backendData.riceUsed ?? 0);
    const riceLoan = Number(backendData.riceLoan ?? rec.rice_loan ?? 0);
    const riceSignedLoan = riceRec < 0 ? Math.abs(riceRec) : 0;
    const riceTotalUsed = roundToThree(riceUsed + riceLoan + riceSignedLoan);
    const riceBal = riceLoan > 0 && backendData.riceBalance !== undefined
      ? roundToThree(Number(backendData.riceBalance) - riceLoan)
      : Number(backendData.riceBalance ?? 0);

    const dalRec = Number(backendData.dalReceived ?? rec.dal_received ?? 0);
    const dalUsed = Number(backendData.dalUsed ?? 0);
    const dalLoan = Number(backendData.dalLoan ?? rec.dal_loan ?? 0);
    const dalSignedLoan = dalRec < 0 ? Math.abs(dalRec) : 0;
    const dalTotalUsed = roundToThree(dalUsed + dalLoan + dalSignedLoan);
    const dalBal = dalLoan > 0 && backendData.dalBalance !== undefined
      ? roundToThree(Number(backendData.dalBalance) - dalLoan)
      : Number(backendData.dalBalance ?? 0);

    const oilRec = Number(backendData.oilReceived ?? rec.oil_received ?? 0);
    const oilUsed = Number(backendData.oilUsed ?? 0);
    const oilLoan = Number(backendData.oilLoan ?? rec.oil_loan ?? 0);
    const oilSignedLoan = oilRec < 0 ? Math.abs(oilRec) : 0;
    const oilTotalUsed = Math.round(oilUsed + oilLoan + oilSignedLoan);
    const oilBal = oilLoan > 0 && backendData.oilBalance !== undefined
      ? Math.round(Number(backendData.oilBalance) - oilLoan)
      : Number(backendData.oilBalance ?? 0);

    const saltRec = Number(backendData.saltReceived ?? rec.salt_received ?? 0);
    const saltUsed = Number(backendData.saltUsed ?? 0);
    const saltLoan = Number(backendData.saltLoan ?? rec.salt_loan ?? 0);
    const saltSignedLoan = saltRec < 0 ? Math.abs(saltRec) : 0;
    const saltTotalUsed = roundToThree(saltUsed + saltLoan + saltSignedLoan);
    const saltBal = saltLoan > 0 && backendData.saltBalance !== undefined
      ? roundToThree(Number(backendData.saltBalance) - saltLoan)
      : Number(backendData.saltBalance ?? 0);

    // Opening calculation: previous day's balance or derived from Day 1 balance
    const riceOpening = prevRiceBal !== null ? prevRiceBal : roundToThree(riceBal - riceRec + riceUsed);
    const dalOpening = prevDalBal !== null ? prevDalBal : roundToThree(dalBal - dalRec + dalUsed);
    const oilOpening = prevOilBal !== null ? prevOilBal : Math.round(oilBal - oilRec + oilUsed);
    const saltOpening = prevSaltBal !== null ? prevSaltBal : roundToThree(saltBal - saltRec + saltUsed);

    prevRiceBal = riceBal;
    prevDalBal = dalBal;
    prevOilBal = oilBal;
    prevSaltBal = saltBal;

    const holidayOccasion = rec.holidayOccasion || rec.occasion || backendData.holidayOccasion || backendData.occasion || null;

    return {
      date: rec.date,
      day: getWeekday(rec.date),
      status: rec.status,
      holidayOccasion,
      mothers,
      children,
      totalBeneficiaries: mothers + children,
      riceOpening,
      riceReceived: riceRec,
      riceUsed,
      riceLoan,
      riceTotalUsed,
      riceBalance: riceBal,
      dalOpening,
      dalReceived: dalRec,
      dalUsed,
      dalLoan,
      dalTotalUsed,
      dalBalance: dalBal,
      oilOpening,
      oilReceived: oilRec,
      oilUsed,
      oilLoan,
      oilTotalUsed,
      oilBalance: oilBal,
      saltOpening,
      saltReceived: saltRec,
      saltUsed,
      saltLoan,
      saltTotalUsed,
      saltBalance: saltBal,
    };
  });
}

/**
 * Combines daily user records with the authoritative backend form2Daily ledger
 * and partitions them into physical Form 2 menu schedule sections:
 * 1. Group 1: Monday, Wednesday, Friday working days (Chatu + Egg + Potato)
 * 2. Group 2: Tuesday, Thursday, Saturday and working Sundays (Vegetables + Egg + Potato)
 *
 * Suppresses non-working holidays and zero-claim Sundays from Form 2 claims table.
 * Uses authoritative backend schedule and status. Does not classify rows by weekday alone.
 */
export function partitionForm2IntoSections(records = [], form2Daily = []) {
  const dailyMap = new Map();
  for (const item of form2Daily) {
    dailyMap.set(item.date, item);
  }

  const group1Rows = [];
  const group2Rows = [];

  for (const rec of records) {
    const backendData = dailyMap.get(rec.date) || {};
    const wd = getWeekday(rec.date);

    // Suppress non-working holidays and zero-claim days from Form 2
    if (rec.status !== 'WORKING' || !backendData.schedule) {
      continue;
    }

    const pregnant = Number(rec.pregnant_mothers || 0);
    const lactating = Number(rec.lactating_mothers || 0);
    const totalMothers = pregnant + lactating;

    const boys6m3y = Number(rec.boys_6m_3y || 0);
    const girls6m3y = Number(rec.girls_6m_3y || 0);
    const boys3y6y = Number(rec.boys_3y_6y || 0);
    const girls3y6y = Number(rec.girls_3y_6y || 0);
    const totalChildren = boys6m3y + girls6m3y + boys3y6y + girls3y6y;
    const totalBeneficiaries = totalMothers + totalChildren;

    const row = {
      date: rec.date,
      day: wd,
      status: rec.status,
      schedule: backendData.schedule,
      pregnant,
      lactating,
      totalMothers,
      boys6m3y,
      girls6m3y,
      boys3y6y,
      girls3y6y,
      totalChildren,
      totalBeneficiaries,
      chatuTotal: Number(backendData.chatu ?? 0),
      vegTotal: Number(backendData.vegetables ?? 0),
      eggTotal: Number(backendData.egg ?? 0),
      potatoTotal: Number(backendData.potato ?? 0),
      othersTotal: 0,
      dailyTotalClaim: Number(backendData.total ?? 0),
    };

    if (backendData.schedule === 'GROUP_1') {
      group1Rows.push(row);
    } else if (backendData.schedule === 'GROUP_2') {
      group2Rows.push(row);
    }
  }

  const computeSubtotal = (rows) =>
    rows.reduce(
      (acc, r) => ({
        pregnant: acc.pregnant + r.pregnant,
        lactating: acc.lactating + r.lactating,
        totalMothers: acc.totalMothers + r.totalMothers,
        boys6m3y: acc.boys6m3y + r.boys6m3y,
        girls6m3y: acc.girls6m3y + r.girls6m3y,
        boys3y6y: acc.boys3y6y + r.boys3y6y,
        girls3y6y: acc.girls3y6y + r.girls3y6y,
        totalChildren: acc.totalChildren + r.totalChildren,
        totalBeneficiaries: acc.totalBeneficiaries + r.totalBeneficiaries,
        chatuTotal: roundToTwo(acc.chatuTotal + r.chatuTotal),
        vegTotal: roundToTwo(acc.vegTotal + r.vegTotal),
        eggTotal: roundToTwo(acc.eggTotal + r.eggTotal),
        potatoTotal: roundToTwo(acc.potatoTotal + r.potatoTotal),
        othersTotal: 0,
        dailyTotalClaim: roundToTwo(acc.dailyTotalClaim + r.dailyTotalClaim),
      }),
      {
        pregnant: 0,
        lactating: 0,
        totalMothers: 0,
        boys6m3y: 0,
        girls6m3y: 0,
        boys3y6y: 0,
        girls3y6y: 0,
        totalChildren: 0,
        totalBeneficiaries: 0,
        chatuTotal: 0,
        vegTotal: 0,
        eggTotal: 0,
        potatoTotal: 0,
        othersTotal: 0,
        dailyTotalClaim: 0,
      }
    );

  const subtotalGroup1 = computeSubtotal(group1Rows);
  const subtotalGroup2 = computeSubtotal(group2Rows);
  const emptySubtotal = {
    pregnant: 0,
    lactating: 0,
    totalMothers: 0,
    boys6m3y: 0,
    girls6m3y: 0,
    boys3y6y: 0,
    girls3y6y: 0,
    totalChildren: 0,
    totalBeneficiaries: 0,
    chatuTotal: 0,
    vegTotal: 0,
    eggTotal: 0,
    potatoTotal: 0,
    othersTotal: 0,
    dailyTotalClaim: 0,
  };

  const grandTotal = {
    pregnant: subtotalGroup1.pregnant + subtotalGroup2.pregnant,
    lactating: subtotalGroup1.lactating + subtotalGroup2.lactating,
    totalMothers: subtotalGroup1.totalMothers + subtotalGroup2.totalMothers,
    boys6m3y: subtotalGroup1.boys6m3y + subtotalGroup2.boys6m3y,
    girls6m3y: subtotalGroup1.girls6m3y + subtotalGroup2.girls6m3y,
    boys3y6y: subtotalGroup1.boys3y6y + subtotalGroup2.boys3y6y,
    girls3y6y: subtotalGroup1.girls3y6y + subtotalGroup2.girls3y6y,
    totalChildren: subtotalGroup1.totalChildren + subtotalGroup2.totalChildren,
    totalBeneficiaries: subtotalGroup1.totalBeneficiaries + subtotalGroup2.totalBeneficiaries,
    chatuTotal: roundToTwo(subtotalGroup1.chatuTotal + subtotalGroup2.chatuTotal),
    vegTotal: roundToTwo(subtotalGroup1.vegTotal + subtotalGroup2.vegTotal),
    eggTotal: roundToTwo(subtotalGroup1.eggTotal + subtotalGroup2.eggTotal),
    potatoTotal: roundToTwo(subtotalGroup1.potatoTotal + subtotalGroup2.potatoTotal),
    othersTotal: 0,
    dailyTotalClaim: roundToTwo(
      subtotalGroup1.dailyTotalClaim + subtotalGroup2.dailyTotalClaim
    ),
  };

  const totalWorkingDays = group1Rows.length + group2Rows.length;

  const rateSummary = {
    group1: {
      days: group1Rows.length,
      mothers: subtotalGroup1.totalMothers,
      children: subtotalGroup1.totalChildren,
    },
    group2: {
      days: group2Rows.length,
      mothers: subtotalGroup2.totalMothers,
      children: subtotalGroup2.totalChildren,
    },
    totalDays: totalWorkingDays,
    totalBeneficiaries: grandTotal.totalBeneficiaries,
  };

  return {
    group1Rows,
    subtotalGroup1,
    group2Rows,
    subtotalGroup2,
    sundayRows: [], // Kept empty for backwards compatibility
    subtotalSunday: emptySubtotal,
    grandTotal,
    rateSummary,
  };
}

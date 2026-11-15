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

/**
 * Combines daily user records with the authoritative backend form1Daily ledger.
 * Does NOT recalculate consumption or stock balance.
 */
export function mergeForm1DailyRows(records = [], form1Daily = []) {
  const dailyMap = new Map();
  for (const item of form1Daily) {
    dailyMap.set(item.date, item);
  }

  return records.map((rec) => {
    const backendData = dailyMap.get(rec.date) || {};
    const mothers = Number(rec.pregnant_mothers || 0) + Number(rec.lactating_mothers || 0);
    const children =
      Number(rec.boys_6m_3y || 0) +
      Number(rec.girls_6m_3y || 0) +
      Number(rec.boys_3y_6y || 0) +
      Number(rec.girls_3y_6y || 0);

    return {
      date: rec.date,
      day: getWeekday(rec.date),
      status: rec.status,
      mothers,
      children,
      totalBeneficiaries: mothers + children,
      riceReceived: Number(backendData.riceReceived ?? rec.rice_received ?? 0),
      riceUsed: Number(backendData.riceUsed ?? 0),
      riceBalance: Number(backendData.riceBalance ?? 0),
      dalReceived: Number(backendData.dalReceived ?? rec.dal_received ?? 0),
      dalUsed: Number(backendData.dalUsed ?? 0),
      dalBalance: Number(backendData.dalBalance ?? 0),
      oilReceived: Number(backendData.oilReceived ?? rec.oil_received ?? 0),
      oilUsed: Number(backendData.oilUsed ?? 0),
      oilBalance: Number(backendData.oilBalance ?? 0),
      saltReceived: Number(backendData.saltReceived ?? rec.salt_received ?? 0),
      saltUsed: Number(backendData.saltUsed ?? 0),
      saltBalance: Number(backendData.saltBalance ?? 0),
    };
  });
}

/**
 * Combines daily user records with the authoritative backend form2Daily ledger
 * and partitions them into the 3 printable schedule sections:
 * 1. Group 1 (Mon, Wed, Fri)
 * 2. Group 2 (Tue, Thu, Sat)
 * 3. Sunday (Sun)
 *
 * Computes display subtotals purely by summing the authoritative backend daily amounts.
 */
export function partitionForm2IntoSections(records = [], form2Daily = []) {
  const dailyMap = new Map();
  for (const item of form2Daily) {
    dailyMap.set(item.date, item);
  }

  const group1Rows = [];
  const group2Rows = [];
  const sundayRows = [];

  for (const rec of records) {
    const backendData = dailyMap.get(rec.date) || {};
    const wd = getWeekday(rec.date);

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
      schedule: backendData.schedule || null,
      pregnant,
      lactating,
      totalMothers,
      boys6m3y,
      girls6m3y,
      boys3y6y,
      girls3y6y,
      totalChildren,
      totalBeneficiaries,
      vegTotal: Number(backendData.vegetables ?? 0),
      potatoTotal: Number(backendData.potato ?? 0),
      eggTotal: Number(backendData.egg ?? 0),
      chatuTotal: Number(backendData.chatu ?? 0),
      dailyTotalClaim: Number(backendData.total ?? 0),
    };

    if ([1, 3, 5].includes(wd)) {
      group1Rows.push(row);
    } else if ([2, 4, 6].includes(wd)) {
      group2Rows.push(row);
    } else if (wd === 0) {
      sundayRows.push(row);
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
        vegTotal: roundToTwo(acc.vegTotal + r.vegTotal),
        potatoTotal: roundToTwo(acc.potatoTotal + r.potatoTotal),
        eggTotal: roundToTwo(acc.eggTotal + r.eggTotal),
        chatuTotal: roundToTwo(acc.chatuTotal + r.chatuTotal),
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
        vegTotal: 0,
        potatoTotal: 0,
        eggTotal: 0,
        chatuTotal: 0,
        dailyTotalClaim: 0,
      }
    );

  const subtotalGroup1 = computeSubtotal(group1Rows);
  const subtotalGroup2 = computeSubtotal(group2Rows);
  const subtotalSunday = computeSubtotal(sundayRows);

  const grandTotal = {
    pregnant: subtotalGroup1.pregnant + subtotalGroup2.pregnant + subtotalSunday.pregnant,
    lactating: subtotalGroup1.lactating + subtotalGroup2.lactating + subtotalSunday.lactating,
    totalMothers: subtotalGroup1.totalMothers + subtotalGroup2.totalMothers + subtotalSunday.totalMothers,
    boys6m3y: subtotalGroup1.boys6m3y + subtotalGroup2.boys6m3y + subtotalSunday.boys6m3y,
    girls6m3y: subtotalGroup1.girls6m3y + subtotalGroup2.girls6m3y + subtotalSunday.girls6m3y,
    boys3y6y: subtotalGroup1.boys3y6y + subtotalGroup2.boys3y6y + subtotalSunday.boys3y6y,
    girls3y6y: subtotalGroup1.girls3y6y + subtotalGroup2.girls3y6y + subtotalSunday.girls3y6y,
    totalChildren: subtotalGroup1.totalChildren + subtotalGroup2.totalChildren + subtotalSunday.totalChildren,
    totalBeneficiaries: subtotalGroup1.totalBeneficiaries + subtotalGroup2.totalBeneficiaries + subtotalSunday.totalBeneficiaries,
    vegTotal: roundToTwo(subtotalGroup1.vegTotal + subtotalGroup2.vegTotal + subtotalSunday.vegTotal),
    potatoTotal: roundToTwo(subtotalGroup1.potatoTotal + subtotalGroup2.potatoTotal + subtotalSunday.potatoTotal),
    eggTotal: roundToTwo(subtotalGroup1.eggTotal + subtotalGroup2.eggTotal + subtotalSunday.eggTotal),
    chatuTotal: roundToTwo(subtotalGroup1.chatuTotal + subtotalGroup2.chatuTotal + subtotalSunday.chatuTotal),
    dailyTotalClaim: roundToTwo(
      subtotalGroup1.dailyTotalClaim + subtotalGroup2.dailyTotalClaim + subtotalSunday.dailyTotalClaim
    ),
  };

  return {
    group1Rows,
    subtotalGroup1,
    group2Rows,
    subtotalGroup2,
    sundayRows,
    subtotalSunday,
    grandTotal,
  };
}

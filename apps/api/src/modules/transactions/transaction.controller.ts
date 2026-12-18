import { Request, Response, NextFunction } from 'express';
import { TransactionService } from './transaction.service.js';
import { DailyReportVerifyService } from './daily-report-verify.service.js';
import { ownDataUserId } from '../../common/roles.js';
import { TransactionCalculator } from './transaction.calculator.js';
import { sendSuccess } from '../../common/response.js';

export class TransactionController {
  static async create(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.createTransaction(req.body, req.user!);
      return sendSuccess(res, result, 'Transaction slip created successfully', 201);
    } catch (err) {
      next(err);
    }
  }

  // Declare Transactions → Add: a slip into the shift's cycle of ?date=YYYY-MM-DD (declared or not)
  static async createDeclared(req: Request, res: Response, next: NextFunction) {
    try {
      const date = String(req.query.date || '');
      const result = await TransactionService.createTransaction(req.body, req.user!, { declareDate: date });
      return sendSuccess(res, result, 'Transaction slip created successfully', 201);
    } catch (err) {
      next(err);
    }
  }

  static async dailyReport(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = parseInt(req.query.shiftId as string, 10);
      const date = req.query.date as string | undefined;
      const agentId = req.query.agentId ? parseInt(req.query.agentId as string, 10) : undefined;
      const result = await TransactionService.getDailyReport({ shiftId, date, agentId });
      return sendSuccess(res, result, 'Daily report retrieved');
    } catch (err) {
      next(err);
    }
  }

  // Daily Report → Verify / Verified per party (see DailyReportVerifyService)
  static async dailyReportVerifications(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await DailyReportVerifyService.list(req.query.shiftId, req.query.date, req.user!);
      return sendSuccess(res, result, 'Daily report verifications retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async dailyReportVerify(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await DailyReportVerifyService.verify(req.body || {}, req.user!);
      return sendSuccess(res, result, 'Party verified');
    } catch (err) {
      next(err);
    }
  }

  static async dailyReportUnverify(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await DailyReportVerifyService.unverify(req.body || {}, req.user!);
      return sendSuccess(res, result, 'Party verification removed');
    } catch (err) {
      next(err);
    }
  }

  static async shiftProfitLossReport(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const result = await TransactionService.getShiftProfitLossReport({ fromDate, toDate });
      return sendSuccess(res, result, 'Shift Profit & Loss report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async allShiftPartyReport(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const agentId = req.query.agentId ? parseInt(req.query.agentId as string, 10) : undefined;
      const groupName = req.query.groupName as string | undefined;
      const partyId = req.query.partyId ? parseInt(req.query.partyId as string, 10) : undefined;
      const search = req.query.search as string | undefined;
      // view=party: the "ALL SHIFT REPORT" popup for one party (click on its name)
      if (req.query.view === 'party') {
        const detail = await TransactionService.getAllShiftPartyDetail({ partyId: partyId || 0, fromDate, toDate });
        return sendSuccess(res, detail, 'All shift party report retrieved');
      }
      // view=full: the All Shift Report page's complete live column set over every ledger.
      if (req.query.view === 'full') {
        const mode = req.query.searchMode as string | undefined;
        const status = req.query.partyStatus as string | undefined;
        const full = await TransactionService.getAllShiftReport({
          fromDate,
          toDate,
          agentId,
          dealing: (req.query.dealing as string | undefined) || undefined,
          partyStatus: status === 'ACTIVE' || status === 'INACTIVE' ? status : undefined,
          search,
          searchMode: mode === 'CONTAINS' || mode === 'END_WITH' ? mode : 'START_WITH',
        });
        return sendSuccess(res, full, 'All shift report retrieved');
      }
      const searchMode = (req.query.searchMode as 'START_WITH' | 'CONTAINS' | undefined) || 'START_WITH';
      const result = await TransactionService.getAllShiftPartyReport({ fromDate, toDate, agentId, groupName, partyId, search, searchMode });
      return sendSuccess(res, result, 'All shift report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async settlingReport(req: Request, res: Response, next: NextFunction) {
    try {
      const partyId = parseInt(req.query.partyId as string, 10);
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const result = await TransactionService.getSettlingReport({ partyId, fromDate, toDate });
      return sendSuccess(res, result, 'Settling report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async settlingDayDetail(req: Request, res: Response, next: NextFunction) {
    try {
      const partyId = parseInt(req.query.partyId as string, 10);
      const date = req.query.date as string;
      const result = await TransactionService.getSettlingDayDetail({ partyId, date });
      return sendSuccess(res, result, 'Settling day detail retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async hvsProcess(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const agentId = req.query.agentId ? parseInt(req.query.agentId as string, 10) : undefined;
      const result = await TransactionService.getHvsProcessData({ fromDate, toDate, agentId });
      return sendSuccess(res, result, 'HVS process data retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async hvsPartyDetail(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const partyId = parseInt(req.query.partyId as string, 10);
      const result = await TransactionService.getHvsPartyDetail({ fromDate, toDate, partyId });
      return sendSuccess(res, result, 'HVS party detail retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async hvsGoProcess(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.processHvs(req.body, req.user!);
      return sendSuccess(res, result, 'HVS process posted', 201);
    } catch (err) {
      next(err);
    }
  }

  static async productivityReport(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const dMin = req.query.dMin ? parseFloat(req.query.dMin as string) : undefined;
      const result = await TransactionService.getProductivityReport({ fromDate, toDate, shiftId, dMin });
      return sendSuccess(res, result, 'Productivity report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async productivityDetail(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.getProductivityDetail({
        fromDate: req.query.fromDate as string,
        toDate: req.query.toDate as string,
        shiftId: req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined,
        userId: parseInt(req.query.userId as string, 10) || 0,
      });
      return sendSuccess(res, result, 'Productivity detail retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async productivityShift(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const result = await TransactionService.getProductivityShiftReport({ fromDate, toDate });
      return sendSuccess(res, result, 'Productivity shift report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async productivityAuditDetail(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.getProductivityAuditDetail({
        fromDate: req.query.fromDate as string,
        toDate: req.query.toDate as string,
        shiftId: req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined,
        userId: parseInt((req.query.userId || req.query.staffId) as string, 10) || 0,
      });
      return sendSuccess(res, result, 'Productivity audit detail retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async productivityAudit(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const result = await TransactionService.getProductivityAudit({ fromDate, toDate, shiftId });
      return sendSuccess(res, result, 'Productivity audit retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async collectionView(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = parseInt(req.query.shiftId as string, 10);
      const date = req.query.date as string;
      // ?lastDeclared=true: the cycle date of the shift's latest declared result (Declare
      // Jantri opens a picked shift on it)
      if (req.query.lastDeclared === 'true') {
        const lastDeclaredDate = await TransactionService.lastDeclaredDateFor(shiftId);
        return sendSuccess(res, { lastDeclaredDate }, 'Last declared date retrieved');
      }
      // ?declaredOnly=true: just the day's declared number (Jantri View popup highlight)
      if (req.query.declaredOnly === 'true') {
        const declaredNumber = await TransactionService.declaredNumberFor(shiftId, date);
        return sendSuccess(res, { declaredNumber }, 'Declared number retrieved');
      }
      const commission = req.query.commission === 'true';
      const hissa = req.query.hissa === 'true';
      const dibba = req.query.dibba === 'true';
      const akhMix = req.query.akhMix === 'true';
      // HPL-Jantri (Live Transactions): Commission + Hissa except SYSTEM accounts (HP A/C), exact
      const hpl = req.query.hpl === 'true';
      // Main Jantri (F7): Amount Less / Less %age taken off before the round-up to 50
      const mainJantri = req.query.mainJantri === 'true';
      // Daily Report party popup: the party's exact amounts, each cell rounded up to 50
      const round50 = req.query.round50 === 'true';
      const amtLess = req.query.amtLess ? parseFloat(req.query.amtLess as string) : undefined;
      const lessPercent = req.query.lessPercent ? parseFloat(req.query.lessPercent as string) : undefined;
      // Repeatable ?partyIds=1&partyIds=2, or a single comma-separated value — both forms
      // collapse to the same list. Absent means "every party", as before.
      const rawPartyIds = req.query.partyIds;
      const partyIds = (Array.isArray(rawPartyIds) ? rawPartyIds : rawPartyIds ? [rawPartyIds] : [])
        .flatMap(v => String(v).split(','))
        .map(v => parseInt(v.trim(), 10))
        .filter(n => Number.isInteger(n) && n > 0);
      // optional range end (All Shift Report party → shift jantri); absent = the single day
      const toDate = typeof req.query.toDate === 'string' && req.query.toDate ? req.query.toDate : undefined;
      const result = await TransactionService.getCollectionView({ shiftId, date, commission, hissa, dibba, akhMix, amtLess, lessPercent, partyIds, hpl, mainJantri, round50, toDate });
      return sendSuccess(res, result, 'Collection view retrieved');
    } catch (err) {
      next(err);
    }
  }

  // GET /transactions/cut-factors?partyIds=1,2 — Jantri View's "Cut Consolidate Jantri": each
  // party's Commission + Hissa factor ({ "1": 0.45 })
  static async cutFactors(req: Request, res: Response, next: NextFunction) {
    try {
      const raw = req.query.partyIds;
      const partyIds = (Array.isArray(raw) ? raw : raw ? [raw] : [])
        .flatMap(v => String(v).split(','))
        .map(v => parseInt(v.trim(), 10))
        .filter(n => Number.isInteger(n) && n > 0);
      const factors = await TransactionService.getCutFactors(partyIds);
      return sendSuccess(res, factors, 'Cut factors retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async findKwada(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const date = req.query.date as string | undefined;
      const amount = parseFloat(req.query.amount as string);
      const count = req.query.count !== undefined && req.query.count !== '' ? parseInt(req.query.count as string, 10) : undefined;
      const result = await TransactionService.findKwadaTransactions({ shiftId, date, amount, count });
      return sendSuccess(res, result, 'Kwada transactions retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async absentParties(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = parseInt(req.query.shiftId as string, 10);
      const date = req.query.date as string;
      const result = await TransactionService.getAbsentParties({ shiftId, date });
      return sendSuccess(res, result, 'Absent parties retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async beforeAfterDeclare(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = parseInt(req.query.shiftId as string, 10);
      const date = req.query.date as string;
      const mode = (req.query.mode as 'BEFORE' | 'AFTER' | undefined) || 'BEFORE';
      const result = await TransactionService.getTransBeforeAfterDeclare({ shiftId, date, mode });
      return sendSuccess(res, result, 'Trans before/after declare retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async plBeforeAfterDeclare(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const result = await TransactionService.getPlBeforeAfterDeclare({ fromDate, toDate, shiftId });
      return sendSuccess(res, result, 'P&L before/after declare retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async afterTiming(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const result = await TransactionService.getTransAfterTiming({ fromDate, toDate });
      return sendSuccess(res, result, 'Trans after timing retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async list(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const partyId = req.query.partyId ? parseInt(req.query.partyId as string, 10) : undefined;
      const status = req.query.status as string;
      const auditStatus = req.query.auditStatus as string;
      const search = req.query.search as string;
      const date = req.query.date as string | undefined;
      const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
      // no ?limit= → the service decides (every slip of a shift / day, else 100)
      const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;

      // DATA ENTRY OPERATOR only ever sees the slips they entered themselves; every other
      // role gets undefined here and the unrestricted list, exactly as before.
      const ownerUserId = ownDataUserId(req.user);

      const listMode = req.query.listMode === 'DELETED' ? 'DELETED' : req.query.listMode === 'ACTIVE' ? 'ACTIVE' : undefined;
      const searchMode = req.query.searchMode === 'START_WITH' ? 'START_WITH' : undefined;
      const list = await TransactionService.listTransactions({ shiftId, partyId, status, auditStatus, search, searchMode, date, page, limit, ownerUserId, listMode });
      return sendSuccess(res, list, 'Transactions retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async getById(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseInt(req.params.id as string, 10);
      if (isNaN(id)) {
        return sendSuccess(res, null, 'Invalid transaction ID');
      }
      await TransactionService.assertOwnTransaction(id, ownDataUserId(req.user));
      const tx = await TransactionService.getTransactionById(id);
      return sendSuccess(res, tx, 'Transaction details retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async getEntries(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseInt(req.params.id as string, 10);
      await TransactionService.assertOwnTransaction(id, ownDataUserId(req.user));
      const entries = await TransactionService.getTransactionEntries(id);
      return sendSuccess(res, entries, 'Transaction entries retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async update(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseInt(req.params.id as string, 10);
      const { totalAmount } = req.body;
      const updated = await TransactionService.updateTransaction(id, totalAmount, req.user!);
      return sendSuccess(res, updated, 'Transaction updated');
    } catch (err) {
      next(err);
    }
  }

  static async updateEntries(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseInt(req.params.id as string, 10);
      const { entries } = req.body;
      const updated = await TransactionService.updateTransactionEntries(id, entries || [], req.user!);
      return sendSuccess(res, updated, 'Transaction entries updated');
    } catch (err) {
      next(err);
    }
  }

  // Declare Transactions → Edit: replace a declared shift's slip entries
  static async updateDeclaredEntries(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseInt(req.params.id as string, 10);
      const { entries } = req.body;
      const updated = await TransactionService.updateTransactionEntries(id, entries || [], req.user!, { declaredEdit: true });
      return sendSuccess(res, updated, 'Declared transaction entries updated');
    } catch (err) {
      next(err);
    }
  }

  static async updateAudit(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseInt(req.params.id as string, 10);
      const { auditStatus, mistakeRemark } = req.body;
      const updated = await TransactionService.updateAuditStatus(
        id,
        auditStatus,
        req.user!,
        typeof mistakeRemark === 'string' ? mistakeRemark : undefined
      );
      return sendSuccess(res, updated, 'Transaction audit status updated');
    } catch (err) {
      next(err);
    }
  }

  static async delete(req: Request, res: Response, next: NextFunction) {
    try {
      const id = parseInt(req.params.id as string, 10);
      const result = await TransactionService.deleteTransaction(id, req.user!);
      return sendSuccess(res, result, 'Transaction deleted successfully');
    } catch (err) {
      next(err);
    }
  }

  static async listEntriesAsc(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const fromDate = req.query.fromDate as string | undefined;
      const toDate = req.query.toDate as string | undefined;
      const minAmount = req.query.minAmount ? parseFloat(req.query.minAmount as string) : undefined;
      const list = await TransactionService.listEntriesAsc({ shiftId, fromDate, toDate, minAmount });
      return sendSuccess(res, list, 'Transaction entries retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async hawaPattiSummary(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.getHawaPattiSummary({
        month: parseInt(req.query.month as string, 10),
        year: parseInt(req.query.year as string, 10),
        agentId: req.query.agentId ? parseInt(req.query.agentId as string, 10) : undefined,
        onBase: req.query.onBase === '1' || req.query.onBase === 'true',
      });
      return sendSuccess(res, result, 'Hawa patti summary retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async vapsiReport(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.getVapsiReport({
        month: parseInt(req.query.month as string, 10),
        year: parseInt(req.query.year as string, 10),
      });
      return sendSuccess(res, result, 'Vapsi report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async hawaPattiReport(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.getHawaPattiReport({
        month: parseInt(req.query.month as string, 10),
        year: parseInt(req.query.year as string, 10),
      });
      return sendSuccess(res, result, 'Hawa patti report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async hawaPattiProcess(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.processHawaPatti(req.body, req.user!);
      return sendSuccess(res, result, 'Hawa patti voucher processed', 201);
    } catch (err) {
      next(err);
    }
  }

  static async vapsiSummary(req: Request, res: Response, next: NextFunction) {
    try {
      const flag = (v: unknown) => v === '1' || v === 'true';
      const result = await TransactionService.getVapsiSummary({
        month: parseInt(req.query.month as string, 10),
        year: parseInt(req.query.year as string, 10),
        agentId: req.query.agentId ? parseInt(req.query.agentId as string, 10) : undefined,
        partyId: req.query.partyId ? parseInt(req.query.partyId as string, 10) : undefined,
        withHp: flag(req.query.withHp),
        onBase: flag(req.query.onBase),
      });
      return sendSuccess(res, result, 'Vapsi summary retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async vapsiProcess(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.processVapsi(req.body, req.user!);
      return sendSuccess(res, result, 'Vapsi voucher processed', 201);
    } catch (err) {
      next(err);
    }
  }

  static async cashAgentReport(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.getCashAgentReport({
        fromDate: req.query.fromDate as string,
        toDate: req.query.toDate as string,
      });
      return sendSuccess(res, result, 'Cash report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async settlementAgentRows(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await TransactionService.getSettlementAgentRows({
        fromDate: req.query.fromDate as string,
        toDate: req.query.toDate as string,
        agentId: parseInt(req.query.agentId as string, 10) || 0,
      });
      return sendSuccess(res, result, 'Settlement agent rows retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async outstandingAgentGroup(req: Request, res: Response, next: NextFunction) {
    try {
      const asOfDate = (req.query.date as string) || new Date().toISOString().slice(0, 10);
      const agentIds = String(req.query.agentIds || '')
        .split(',')
        .map(v => parseInt(v, 10))
        .filter(n => Number.isInteger(n) && n > 0);
      const result = await TransactionService.getOutstandingAgentGroup({ asOfDate, agentIds });
      return sendSuccess(res, result, 'Outstanding agent-group retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async outstandingReport(req: Request, res: Response, next: NextFunction) {
    try {
      const asOfDate = (req.query.date as string) || new Date().toISOString().slice(0, 10);
      const agentIds = String(req.query.agentIds || '')
        .split(',')
        .map(v => parseInt(v, 10))
        .filter(n => Number.isInteger(n) && n > 0);
      const result = await TransactionService.getOutstandingReport({ asOfDate, agentIds });
      return sendSuccess(res, result, 'Outstanding report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async trialBalance(req: Request, res: Response, next: NextFunction) {
    try {
      const asOfDate = (req.query.date as string) || new Date().toISOString().slice(0, 10);
      const result = await TransactionService.getTrialBalance({ asOfDate });
      return sendSuccess(res, result, 'Trial balance retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async adminCash(req: Request, res: Response, next: NextFunction) {
    try {
      const partyId = parseInt(req.query.partyId as string, 10);
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const result = await TransactionService.getAdminCash({ partyId, fromDate, toDate });
      return sendSuccess(res, result, 'Admin cash retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async tpcReport(req: Request, res: Response, next: NextFunction) {
    try {
      const fromDate = req.query.fromDate as string;
      const toDate = req.query.toDate as string;
      const result = await TransactionService.getTpcReport({ fromDate, toDate });
      return sendSuccess(res, result, 'TPC report retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async partyCollectionTotals(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const fromDate = req.query.fromDate as string | undefined;
      const toDate = req.query.toDate as string | undefined;
      const list = await TransactionService.getPartyCollectionTotals({ shiftId, fromDate, toDate });
      return sendSuccess(res, list, 'Party collection totals retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async listDuplicates(req: Request, res: Response, next: NextFunction) {
    try {
      const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string, 10) : undefined;
      const date = req.query.date as string;
      const duplicates = await TransactionService.listDuplicates({ shiftId, date });
      return sendSuccess(res, duplicates, 'Duplicates retrieved');
    } catch (err) {
      next(err);
    }
  }

  static async copyNextShift(req: Request, res: Response, next: NextFunction) {
    try {
      const transactionId = parseInt(req.params.id as string, 10);
      const { targetShiftId } = req.body;
      await TransactionService.assertOwnTransaction(transactionId, ownDataUserId(req.user));
      const copied = await TransactionService.copyToNextShift(transactionId, targetShiftId, req.user);
      return sendSuccess(res, copied, 'Transaction copied to next shift', 201);
    } catch (err) {
      next(err);
    }
  }

  static generateCross(req: Request, res: Response, next: NextFunction) {
    try {
      const { digits, withJoda, amount } = req.body;
      const items = TransactionCalculator.generateCross(digits, withJoda, amount);
      return sendSuccess(res, items, 'Cross generated');
    } catch (err) {
      next(err);
    }
  }

  static generateFromTo(req: Request, res: Response, next: NextFunction) {
    try {
      const { fromNumber, toNumber, withPalti, amount } = req.body;
      const items = TransactionCalculator.generateFromTo(fromNumber, toNumber, withPalti, amount);
      return sendSuccess(res, items, 'From-To generated');
    } catch (err) {
      next(err);
    }
  }

  static generateRandom(req: Request, res: Response, next: NextFunction) {
    try {
      const { count, amount } = req.body;
      const items = TransactionCalculator.generateRandom(count, amount);
      return sendSuccess(res, items, 'Random generated');
    } catch (err) {
      next(err);
    }
  }
}

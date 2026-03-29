/**
 * ⚡🦀 OverClawck — Shift Engine
 * Named time blocks for autonomous overnight work.
 * Shifts define recurring windows (e.g. 23:00-07:00). Queue tasks to a shift,
 * and when the window opens, work executes. When it closes, a report generates.
 */

import { v4 as uuid } from 'uuid';
import {
  Shift, ShiftItem, ShiftReport, ShiftInput, QueueShiftItemInput,
  OverClawckConfig, SPEC_VERSION, RuntimeType, Job,
} from './types';
import { OverClawckDB } from './database';
import { ProgressStreamer } from './progress';
import { OverClawck } from './overclawck';
import { RuntimeExecutor } from './executor';

export class ShiftEngine {
  private executor: RuntimeExecutor;

  constructor(
    private engine: OverClawck,
    private db: OverClawckDB,
    private progress: ProgressStreamer,
    private config: OverClawckConfig,
  ) {
    this.executor = new RuntimeExecutor(this.config);
  }

  // ─── Create Shift ──────────────────────────────────────

  createShift(input: ShiftInput): Shift {
    // Validate time format
    if (!this.isValidTimeFormat(input.start_time)) {
      throw new Error(`Invalid start_time format: ${input.start_time}. Use HH:MM (24h)`);
    }
    if (!this.isValidTimeFormat(input.end_time)) {
      throw new Error(`Invalid end_time format: ${input.end_time}. Use HH:MM (24h)`);
    }

    // Check for duplicate name
    const existing = this.db.getShiftByName(input.name);
    if (existing) {
      throw new Error(`Shift with name "${input.name}" already exists`);
    }

    const shift: Shift = {
      id: uuid(),
      name: input.name,
      start_time: input.start_time,
      end_time: input.end_time,
      timezone: input.timezone || 'America/New_York',
      status: 'idle',
      created_at: new Date().toISOString(),
      last_run_at: null,
      last_report: '',
      enabled: true,
      delivery_channel: input.delivery_channel || '',
      delivery_target: input.delivery_target || '',
    };

    return this.db.insertShift(shift);
  }

  // ─── List & Get ────────────────────────────────────────

  listShifts(filters?: { status?: string; enabled?: boolean }): Shift[] {
    return this.db.queryShifts(filters as any);
  }

  getShift(idOrName: string): Shift | null {
    // Try by ID first
    let shift = this.db.getShiftById(idOrName);
    if (!shift) {
      // Try by name
      shift = this.db.getShiftByName(idOrName);
    }
    return shift;
  }

  // ─── Delete ────────────────────────────────────────────

  deleteShift(idOrName: string): boolean {
    const shift = this.getShift(idOrName);
    if (!shift) return false;
    return this.db.deleteShift(shift.id);
  }

  // ─── Enable / Disable ──────────────────────────────────

  enableShift(idOrName: string): Shift | null {
    const shift = this.getShift(idOrName);
    if (!shift) return null;
    return this.db.updateShift(shift.id, { enabled: true });
  }

  disableShift(idOrName: string): Shift | null {
    const shift = this.getShift(idOrName);
    if (!shift) return null;
    return this.db.updateShift(shift.id, { enabled: false });
  }

  // ─── Queue Item ────────────────────────────────────────

  queueItem(shiftIdOrName: string, input: QueueShiftItemInput): ShiftItem {
    const shift = this.getShift(shiftIdOrName);
    if (!shift) throw new Error(`Shift not found: ${shiftIdOrName}`);

    const item: ShiftItem = {
      id: uuid(),
      shift_id: shift.id,
      plan_id: input.plan_id || '',
      name: input.name,
      prompt: input.prompt,
      priority: input.priority || 'medium',
      status: 'queued',
      created_at: new Date().toISOString(),
      started_at: null,
      completed_at: null,
      summary: '',
      runtime: input.runtime || this.config.default_runtime,
    };

    return this.db.insertShiftItem(item);
  }

  // ─── List Items ────────────────────────────────────────

  listItems(shiftIdOrName: string, status?: string): ShiftItem[] {
    const shift = this.getShift(shiftIdOrName);
    if (!shift) return [];
    return this.db.getShiftItemsByShift(shift.id, status);
  }

  // ─── Remove Item ───────────────────────────────────────

  removeItem(itemId: string): boolean {
    return this.db.deleteShiftItem(itemId);
  }

  // ─── Start Shift ───────────────────────────────────────

  async startShift(idOrName: string): Promise<Shift> {
    const shift = this.getShift(idOrName);
    if (!shift) throw new Error(`Shift not found: ${idOrName}`);
    if (shift.status === 'active') throw new Error(`Shift "${shift.name}" is already active`);

    const now = new Date().toISOString();
    this.db.updateShift(shift.id, { status: 'active', last_run_at: now });

    this.log(`⚡ Starting shift: ${shift.name}`);

    // Emit progress event
    await this.emitShiftEvent(shift, 'shift_started', `Shift "${shift.name}" started`);

    // Execute all queued items sequentially
    const items = this.db.getShiftItemsByShift(shift.id, 'queued');

    for (const item of items) {
      // Mark as running
      this.db.updateShiftItem(item.id, {
        status: 'running',
        started_at: new Date().toISOString()
      });

      this.log(`  ▶ Running: ${item.name}`);

      try {
        const result = await this.executeItem(item, shift);

        this.db.updateShiftItem(item.id, {
          status: result.success ? 'completed' : 'failed',
          completed_at: new Date().toISOString(),
          summary: result.output.substring(0, 2000),
        });

        if (result.success) {
          this.log(`  ✓ Completed: ${item.name}`);
        } else {
          this.log(`  ✗ Failed: ${item.name} — ${result.error.substring(0, 200)}`);
        }
      } catch (err: any) {
        this.db.updateShiftItem(item.id, {
          status: 'failed',
          completed_at: new Date().toISOString(),
          summary: err.message,
        });
        this.log(`  ✗ Error: ${item.name} — ${err.message}`);
      }
    }

    return this.db.getShiftById(shift.id)!;
  }

  // ─── End Shift ─────────────────────────────────────────

  async endShift(idOrName: string): Promise<ShiftReport> {
    const shift = this.getShift(idOrName);
    if (!shift) throw new Error(`Shift not found: ${idOrName}`);

    const report = this.generateReport(shift);

    // Store report and mark as completed
    this.db.updateShift(shift.id, {
      status: 'idle',
      last_report: JSON.stringify(report),
    });

    this.log(`⚡ Shift ended: ${shift.name}`);
    this.log(`   ${report.items_completed}/${report.total_items} completed, ${report.items_failed} failed, ${report.items_skipped} skipped`);

    // Emit progress event with report
    await this.emitShiftEvent(shift, 'shift_completed', `Shift "${shift.name}" completed`, { report });

    // Deliver report if channel configured
    if (shift.delivery_channel && this.config.channel_notify_url) {
      try {
        await fetch(this.config.channel_notify_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'shift_report',
            shift_id: shift.id,
            shift_name: shift.name,
            message: report.formatted,
            report,
            delivery_channel: shift.delivery_channel,
            delivery_target: shift.delivery_target,
          }),
        });
      } catch {}
    }

    // Reset completed/failed items back to queued for next run?
    // No — items stay terminal. User must re-queue if needed.

    return report;
  }

  // ─── Get Report ────────────────────────────────────────

  getReport(idOrName: string): ShiftReport | null {
    const shift = this.getShift(idOrName);
    if (!shift || !shift.last_report) return null;
    try {
      return JSON.parse(shift.last_report);
    } catch {
      return null;
    }
  }

  // ─── Time Window Utilities ─────────────────────────────

  isInWindow(idOrName: string): boolean {
    const shift = this.getShift(idOrName);
    if (!shift || !shift.enabled) return false;
    return this.isTimeInWindow(shift.start_time, shift.end_time, shift.timezone);
  }

  getNextStart(idOrName: string): Date | null {
    const shift = this.getShift(idOrName);
    if (!shift) return null;
    return this.calculateNextStart(shift.start_time, shift.timezone);
  }

  // ─── Generate Installation Commands ────────────────────

  getInstallCommands(idOrName: string, dataDir: string): string[] {
    const shift = this.getShift(idOrName);
    if (!shift) return [];

    const [startH, startM] = shift.start_time.split(':').map(Number);
    const [endH, endM] = shift.end_time.split(':').map(Number);

    const channelArg = shift.delivery_channel ? ` --channel ${shift.delivery_channel}` : '';
    const targetArg = shift.delivery_target ? ` --to ${shift.delivery_target}` : '';

    const commands: string[] = [];

    // Start shift command
    commands.push(
      `openclaw cron add --name "overclawck-${shift.name}-start" --cron "${startM} ${startH} * * *" --tz ${shift.timezone} --session isolated --announce${channelArg}${targetArg} --message "Run: overclawck shift start ${shift.name} -d ${dataDir}"`
    );

    // End shift command
    commands.push(
      `openclaw cron add --name "overclawck-${shift.name}-end" --cron "${endM} ${endH} * * *" --tz ${shift.timezone} --session isolated --announce${channelArg}${targetArg} --message "Run: overclawck shift end ${shift.name} -d ${dataDir}. Deliver the report summary."`
    );

    return commands;
  }

  // ─── Ensure "overnight" Shift ──────────────────────────

  ensureOvernightShift(): Shift {
    let shift = this.db.getShiftByName('overnight');
    if (!shift) {
      shift = this.createShift({
        name: 'overnight',
        start_time: '23:00',
        end_time: '07:00',
        timezone: 'America/New_York',
      });
      this.log(`Created default "overnight" shift (23:00-07:00 America/New_York)`);
    }
    return shift;
  }

  // ─── Private: Execute Item ─────────────────────────────

  private async executeItem(item: ShiftItem, shift: Shift): Promise<{ success: boolean; output: string; error: string }> {
    // Build a mock job-like structure for the executor
    const runtime = (item.runtime || this.config.default_runtime) as RuntimeType;
    const runtimeConfig: Record<string, any> = {};

    // Pass workspace and session from config
    if (this.config.workspace) runtimeConfig.cwd = this.config.workspace;
    if (this.config.session_id) runtimeConfig.session_id = this.config.session_id;
    if (this.config.channel_notify_url) runtimeConfig.channel_notify_url = this.config.channel_notify_url;

    const fakeJob: Job = {
      id: item.id,
      name: item.name,
      prompt: item.prompt,
      priority: item.priority,
      runtime,
      runtime_config: runtimeConfig,
      created_at: item.created_at,
      scheduled_at: null,
      started_at: item.started_at,
      completed_at: null,
      status: 'running',
      result: '',
      error: '',
      retry_count: 0,
      max_retries: 1,
      diagnose_count: 0,
      max_diagnose_retries: 0,
      continue_on_failure: true,
      depends_on: '',
      tags: [],
      client: '',
      project: '',
      source: 'shift',
      clawck_entry_id: '',
      cost_usd: 0,
      tokens_in: 0,
      tokens_out: 0,
      cron: null,
      spec_version: SPEC_VERSION,
      output: '',
    };

    const result = await this.executor.execute(fakeJob);
    return {
      success: result.success,
      output: result.output,
      error: result.error,
    };
  }

  // ─── Private: Generate Report ──────────────────────────

  private generateReport(shift: Shift): ShiftReport {
    const items = this.db.getShiftItemsByShift(shift.id);
    const startedAt = shift.last_run_at || new Date().toISOString();
    const completedAt = new Date().toISOString();

    const completed = items.filter(i => i.status === 'completed').length;
    const failed = items.filter(i => i.status === 'failed').length;
    const skipped = items.filter(i => i.status === 'skipped').length;

    const itemSummaries = items
      .filter(i => i.status !== 'queued')
      .map(i => {
        const dur = i.started_at && i.completed_at
          ? (new Date(i.completed_at).getTime() - new Date(i.started_at).getTime()) / 60000
          : 0;
        return {
          name: i.name,
          status: i.status,
          summary: i.summary.substring(0, 200),
          duration_minutes: Math.round(dur * 10) / 10,
        };
      });

    const totalDuration = (new Date(completedAt).getTime() - new Date(startedAt).getTime()) / 60000;

    // Build formatted text
    const lines: string[] = [];
    lines.push(`Shift Report: ${shift.name}`);
    lines.push(`Started: ${startedAt}`);
    lines.push(`Completed: ${completedAt}`);
    lines.push(`Duration: ${Math.round(totalDuration)}m`);
    lines.push(`Results: ${completed}/${items.length} completed, ${failed} failed, ${skipped} skipped`);
    lines.push('');

    for (const item of itemSummaries) {
      const icon = item.status === 'completed' ? '✅' : item.status === 'failed' ? '❌' : '⏭';
      lines.push(`${icon} ${item.name} (${item.duration_minutes}m)`);
      if (item.summary) {
        lines.push(`   ${item.summary}`);
      }
    }

    return {
      shift_id: shift.id,
      shift_name: shift.name,
      started_at: startedAt,
      completed_at: completedAt,
      duration_minutes: Math.round(totalDuration),
      items_completed: completed,
      items_failed: failed,
      items_skipped: skipped,
      total_items: items.length,
      item_summaries: itemSummaries,
      formatted: lines.join('\n'),
    };
  }

  // ─── Private: Time Utilities ───────────────────────────

  private isValidTimeFormat(time: string): boolean {
    const match = time.match(/^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);
    return match !== null;
  }

  private isTimeInWindow(startTime: string, endTime: string, timezone: string): boolean {
    const now = new Date();

    // Get current time in the shift's timezone
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const currentHour = parseInt(parts.find(p => p.type === 'hour')?.value || '0');
    const currentMinute = parseInt(parts.find(p => p.type === 'minute')?.value || '0');
    const currentMinutes = currentHour * 60 + currentMinute;

    const [startH, startM] = startTime.split(':').map(Number);
    const [endH, endM] = endTime.split(':').map(Number);
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    // Handle midnight wrap (e.g., 23:00 to 07:00)
    if (startMinutes > endMinutes) {
      // Window crosses midnight
      return currentMinutes >= startMinutes || currentMinutes < endMinutes;
    } else {
      // Normal window
      return currentMinutes >= startMinutes && currentMinutes < endMinutes;
    }
  }

  private calculateNextStart(startTime: string, timezone: string): Date {
    const now = new Date();

    // Get current date in target timezone
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const year = parseInt(parts.find(p => p.type === 'year')?.value || '2024');
    const month = parseInt(parts.find(p => p.type === 'month')?.value || '1') - 1;
    const day = parseInt(parts.find(p => p.type === 'day')?.value || '1');
    const currentHour = parseInt(parts.find(p => p.type === 'hour')?.value || '0');
    const currentMinute = parseInt(parts.find(p => p.type === 'minute')?.value || '0');

    const [startH, startM] = startTime.split(':').map(Number);

    // Create next start date
    let nextStart = new Date(year, month, day, startH, startM, 0, 0);

    // If we're past the start time today, schedule for tomorrow
    const currentMinutes = currentHour * 60 + currentMinute;
    const startMinutes = startH * 60 + startM;
    if (currentMinutes >= startMinutes) {
      nextStart.setDate(nextStart.getDate() + 1);
    }

    return nextStart;
  }

  // ─── Private: Emit Event ───────────────────────────────

  private async emitShiftEvent(shift: Shift, event: string, message: string, metadata?: Record<string, any>): Promise<void> {
    if (!this.config.channel_notify_url) return;
    try {
      await fetch(this.config.channel_notify_url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event,
          shift_id: shift.id,
          shift_name: shift.name,
          message,
          timestamp: new Date().toISOString(),
          ...metadata,
        }),
      });
    } catch {}
  }

  // ─── Private: Logging ──────────────────────────────────

  private log(msg: string): void {
    const ts = new Date().toISOString().split('T')[1].split('.')[0];
    console.log(`[${ts}] ${msg}`);
  }
}

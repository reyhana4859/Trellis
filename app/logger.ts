import crypto from "crypto";
import type { LogEntry, LogLevel } from "./types.ts";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const MAX_LOG_BUFFER = 300;

class StructuredLogger {
  private buffer: LogEntry[] = [];
  private minLevel: LogLevel;

  constructor() {
    const envLevel = (process.env.LOG_LEVEL || "info").toLowerCase() as LogLevel;
    this.minLevel = envLevel in LEVEL_PRIORITY ? envLevel : "info";
  }

  public log(
    level: LogLevel,
    module: string,
    message: string,
    meta?: Record<string, unknown>
  ): LogEntry {
    const entry: LogEntry = {
      id: `log_${crypto.randomBytes(4).toString("hex")}`,
      timestamp: new Date().toISOString(),
      level,
      module,
      message,
      meta,
    };

    this.buffer.push(entry);
    if (this.buffer.length > MAX_LOG_BUFFER) {
      this.buffer.shift();
    }

    if (LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[this.minLevel]) {
      const payload = JSON.stringify({
        ts: entry.timestamp,
        level: entry.level,
        module: entry.module,
        msg: entry.message,
        ...(meta ? { meta } : {}),
      });
      if (level === "error") {
        console.error(payload);
      } else if (level === "warn") {
        console.warn(payload);
      } else {
        console.log(payload);
      }
    }

    return entry;
  }

  public debug(module: string, message: string, meta?: Record<string, unknown>) {
    return this.log("debug", module, message, meta);
  }

  public info(module: string, message: string, meta?: Record<string, unknown>) {
    return this.log("info", module, message, meta);
  }

  public warn(module: string, message: string, meta?: Record<string, unknown>) {
    return this.log("warn", module, message, meta);
  }

  public error(module: string, message: string, meta?: Record<string, unknown>) {
    return this.log("error", module, message, meta);
  }

  public getLogs(level?: LogLevel, limit = 100): LogEntry[] {
    const filtered = level
      ? this.buffer.filter((entry) => entry.level === level)
      : this.buffer;
    return filtered.slice(-Math.min(limit, MAX_LOG_BUFFER)).reverse();
  }

  public clear(): void {
    this.buffer = [];
  }
}

export const logger = new StructuredLogger();

import { HttpClient, HttpParams, HttpResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

/** One server log line (mirrors MetaAnime.Core.Logging.LogEntry). */
export interface ServerLogEntry {
  timestamp: string;
  level: 'Trace' | 'Debug' | 'Information' | 'Warning' | 'Error' | 'Critical' | string;
  category: string;
  message: string;
  exception?: string | null;
}

export interface ServerLogsResponse {
  items: ServerLogEntry[];
  capacity: number;
}

@Injectable({ providedIn: 'root' })
export class LogsService {
  private readonly http = inject(HttpClient);

  getLogs(take = 200, level = 'all', search = ''): Observable<ServerLogsResponse> {
    let params = new HttpParams().set('take', String(take)).set('level', level);
    if (search.trim()) params = params.set('search', search.trim());
    return this.http.get<ServerLogsResponse>('/api/v1/logs', { params });
  }

  clearLogs(): Observable<void> {
    return this.http.delete<void>('/api/v1/logs');
  }

  /**
   * Server-side export of the filtered feed. Returns the full response so the caller can read
   * the `Content-Disposition` filename; the panel only holds one page, so a client-side blob
   * would truncate the file.
   */
  exportLogs(level: string, search: string): Observable<HttpResponse<string>> {
    let params = new HttpParams().set('take', '1000').set('level', level);
    if (search.trim()) params = params.set('search', search.trim());

    return this.http.get('/api/v1/logs/export', {
      params,
      observe: 'response',
      responseType: 'text',
    });
  }
}

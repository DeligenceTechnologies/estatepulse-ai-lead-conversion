import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DEFAULT_SCENARIOS, parseConfig, type DemoScenarioRecord } from './demo-scenarios';

/** How long the enabled scenarios are kept in memory; a change in the table shows within this. */
const CACHE_MS = 60_000;

/**
 * The homepage demo's scenarios, from `demo_scenarios`: enabled rows, lowest sortOrder first.
 *
 * An empty table gets DEFAULT_SCENARIOS on start-up (and nothing else ever writes to it, so a row
 * someone edits or disables stays that way). While the table cannot be read (the migration not yet
 * applied, the database down) the demo carries on with DEFAULT_SCENARIOS, so the homepage never
 * loses its demo call.
 */
@Injectable()
export class DemoScenarioService implements OnModuleInit {
  private readonly logger = new Logger(DemoScenarioService.name);
  private cache: { at: number; rows: DemoScenarioRecord[] } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.seed().catch((error: Error) => this.logger.warn(`Demo scenarios not seeded: ${error.message}`));
  }

  /** Writes DEFAULT_SCENARIOS into an empty table. Returns how many were written. */
  async seed(): Promise<number> {
    if ((await this.prisma.demoScenario.count()) > 0) return 0;
    const { count } = await this.prisma.demoScenario.createMany({
      data: DEFAULT_SCENARIOS.map((s) => ({
        slug: s.slug,
        label: s.label,
        summary: s.summary,
        description: s.description,
        example: s.example,
        icon: s.icon,
        enabled: s.enabled,
        sortOrder: s.sortOrder,
        config: s.config as unknown as Prisma.InputJsonValue,
      })),
      skipDuplicates: true,
    });
    this.logger.log(`Demo scenarios: ${count} starting scenarios added`);
    this.cache = null;
    return count;
  }

  /** The scenarios the form offers, in order. Rows whose config could not run a call are left out. */
  async list(): Promise<DemoScenarioRecord[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.rows;
    let rows: DemoScenarioRecord[];
    try {
      const found = await this.prisma.demoScenario.findMany({ where: { enabled: true }, orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] });
      rows = found.flatMap((r) => {
        const config = parseConfig(r.config);
        if (!config) {
          this.logger.warn(`Demo scenario "${r.slug}" skipped: its config needs a greeting and instructions`);
          return [];
        }
        return [{ slug: r.slug, label: r.label, summary: r.summary, description: r.description, example: r.example, icon: r.icon, enabled: r.enabled, sortOrder: r.sortOrder, config }];
      });
    } catch (error) {
      this.logger.warn(`Demo scenarios unreadable, using the built-in ones: ${(error as Error).message}`);
      // Not cached: the table is read again on the next request.
      return DEFAULT_SCENARIOS.filter((s) => s.enabled).sort((a, b) => a.sortOrder - b.sortOrder);
    }
    this.cache = { at: Date.now(), rows };
    return rows;
  }

  /** An enabled scenario by slug; with no slug, the first one (the form's default). Null when none. */
  async find(slug?: string): Promise<DemoScenarioRecord | null> {
    const rows = await this.list();
    return slug ? (rows.find((s) => s.slug === slug) ?? null) : (rows[0] ?? null);
  }
}

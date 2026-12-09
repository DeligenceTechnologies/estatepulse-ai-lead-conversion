import {
  GetAccountCommand,
  LimitExceededException,
  SESv2Client,
  type SESv2ClientConfig,
  SESv2ServiceException,
  SendEmailCommand,
  TooManyRequestsException,
} from '@aws-sdk/client-sesv2';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MailEnv, MailProvider } from '@/common/utils/interface';

export interface SendMailInput {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  idempotencyKey?: string;
}

const SEND_TIMEOUT_MS = 30_000;
const SES_CONNECT_TIMEOUT_MS = 5_000;

const SES_PERMANENT_CLIENT_ERRORS = new Set(['CredentialsProviderError', 'InvalidSignatureException', 'UnrecognizedClientException']);

export class MailDeliveryError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
  ) {
    super(message);
    this.name = 'MailDeliveryError';
  }
}

@Injectable()
export class MailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private readonly provider?: MailProvider;
  private readonly from?: string;
  private readonly sesClient?: SESv2Client;
  private readonly sesConfigurationSet?: string;

  constructor(config: ConfigService<MailEnv, true>) {
    this.provider = config.get('MAIL_PROVIDER', { infer: true });
    this.from = config.get('MAIL_FROM', { infer: true });

    if (this.provider === 'ses') {
      const accessKeyId = config.get('AWS_SES_ACCESS_KEY_ID', { infer: true });
      const secretAccessKey = config.get('AWS_SES_SECRET_ACCESS_KEY', { infer: true });

      const sesConfig: SESv2ClientConfig = {
        region: config.getOrThrow('AWS_SES_REGION', { infer: true }),
        maxAttempts: 3,
        requestHandler: new NodeHttpHandler({ connectionTimeout: SES_CONNECT_TIMEOUT_MS, requestTimeout: SEND_TIMEOUT_MS }),
      };
      if (accessKeyId && secretAccessKey) {
        sesConfig.credentials = { accessKeyId, secretAccessKey };
      }

      this.sesClient = new SESv2Client(sesConfig);
      this.sesConfigurationSet = config.get('AWS_SES_CONFIGURATION_SET', { infer: true });
    }

    this.logger.log(this.provider ? `Mail provider: ${this.provider}` : 'Mail is disabled (MAIL_PROVIDER not set)');
  }

  onModuleInit(): void {
    if (this.sesClient) void this.checkSesAccount(this.sesClient);
  }

  onModuleDestroy(): void {
    this.sesClient?.destroy();
  }

  get enabled(): boolean {
    return this.provider !== undefined;
  }

  private async checkSesAccount(client: SESv2Client): Promise<void> {
    try {
      const account = await client.send(new GetAccountCommand({}), { abortSignal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
      if (!account.SendingEnabled) {
        this.logger.error('SES sending is paused for this account; no email will be delivered');
      } else if (!account.ProductionAccessEnabled) {
        this.logger.warn('SES account is in the sandbox: email is delivered only to verified addresses');
      } else {
        const quota = account.SendQuota;
        this.logger.log(`SES ready (max ${quota?.MaxSendRate ?? '?'}/s, ${quota?.Max24HourSend ?? '?'} per 24h)`);
      }
    } catch (error) {
      this.logger.warn(`Could not read the SES account status: ${(error as Error).message}`);
    }
  }

  async send(mail: SendMailInput): Promise<void> {
    if (this.provider !== 'ses') {
      throw new Error('Mail is not configured: set MAIL_PROVIDER to "ses"');
    }
    return this.sendWithSes(mail);
  }

  private async sendWithSes(mail: SendMailInput): Promise<void> {
    if (!this.sesClient) {
      throw new Error('SES client is not initialised');
    }

    const command = new SendEmailCommand({
      FromEmailAddress: this.from,
      Destination: { ToAddresses: Array.isArray(mail.to) ? mail.to : [mail.to] },
      Content: {
        Simple: {
          Subject: { Data: mail.subject, Charset: 'UTF-8' },
          Body: {
            Html: { Data: mail.html, Charset: 'UTF-8' },
            ...(mail.text ? { Text: { Data: mail.text, Charset: 'UTF-8' } } : {}),
          },
        },
      },
      ...(this.sesConfigurationSet ? { ConfigurationSetName: this.sesConfigurationSet } : {}),
    });

    try {
      await this.sesClient.send(command, { abortSignal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    } catch (error) {
      throw new MailDeliveryError(`SES failed: ${(error as Error).name}: ${(error as Error).message}`, isPermanentSesError(error));
    }
  }
}

function isPermanentSesError(error: unknown): boolean {
  if (error instanceof TooManyRequestsException || error instanceof LimitExceededException) return false;
  if (error instanceof SESv2ServiceException) {
    const status = error.$metadata.httpStatusCode;
    return status !== undefined && status >= 400 && status < 500 && status !== 408;
  }
  return error instanceof Error && SES_PERMANENT_CLIENT_ERRORS.has(error.name);
}

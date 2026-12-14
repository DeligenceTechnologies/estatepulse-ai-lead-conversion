import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { PROVIDER_ID } from '../dto/integrations.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CatalogQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Transform(trim)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 40;
}

/** The credential fields an operator may send. Which ones are needed depends on the provider's auth mode. */
class CredentialFields {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(trim)
  clientId?: string;

  /** Empty on an update = keep the stored secret. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  clientSecret?: string;

  /** Space, comma or newline separated. Sent to Nango comma separated. */
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  scopes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(trim)
  appId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(trim)
  appLink?: string;

  /** Empty on an update = keep the stored key. */
  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  @Transform(trim)
  privateKey?: string;
}

export class CreateNangoIntegrationDto extends CredentialFields {
  @IsString()
  @Matches(PROVIDER_ID, { message: 'Choose a provider from the catalog.' })
  provider!: string;

  /** Defaults to the provider name, which is the key the marketplace prefers. */
  @IsOptional()
  @IsString()
  @Matches(PROVIDER_ID, { message: 'The key may use letters, digits, dots, dashes and underscores (max 100).' })
  uniqueKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Transform(trim)
  displayName?: string;
}

export class UpdateNangoIntegrationDto extends CredentialFields {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Transform(trim)
  displayName?: string;

  /** Replace the stored client ID and secret with the ones in the server's .env. */
  @IsOptional()
  @IsBoolean()
  fromEnv?: boolean;
}

export class DeleteNangoIntegrationQueryDto {
  /** Must repeat the integration key: a typo-proof confirmation. */
  @IsString()
  @Matches(PROVIDER_ID)
  confirm!: string;

  /** Required when organizations still have accounts connected through it. */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  force?: boolean;
}

/** Apply the .env keys to Nango: for these providers, or for every supported one when empty. */
export class ApplyEnvDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Matches(PROVIDER_ID, { each: true })
  providers?: string[];
}

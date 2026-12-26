import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Req, SetMetadata } from '@nestjs/common';
import { IsEmail, IsOptional, IsString, Length, MaxLength, MinLength } from 'class-validator';
import {
  ApiCreatedResponse, ApiForbiddenResponse, ApiNoContentResponse, ApiOkResponse, ApiProperty,
  ApiPropertyOptional, ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ApiStandardErrors } from '../contracts/api-response.decorators.js';
import { Public, type ActorRequest } from './session.guard.js';
import { SessionService, type AdminAuditEntry } from './session.service.js';

export class LoginDto {
  @ApiProperty() @IsString() @MaxLength(32)
  username: string;
  @ApiProperty() @IsString() @MaxLength(512)
  password: string;
}
export class RegisterDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(32) username: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) displayName: string;
  @ApiProperty() @IsString() @MinLength(8) @MaxLength(512) password: string;
}

export class RecoveryRequestDto {
  @ApiProperty() @IsString() @MaxLength(32) username: string;
}
export class RecoveryTokenDto {
  @ApiProperty() @IsString() @MinLength(43) @MaxLength(43) token: string;
}
export class RecoveryResetDto extends RecoveryTokenDto {
  @ApiProperty() @IsString() @MinLength(8) @MaxLength(512) password: string;
}
export class RecoveryChannelDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
  @ApiProperty() @IsString() @MaxLength(512) password: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) mfaCode?: string;
}
export class MfaVerifyLoginDto {
  @ApiProperty() @IsString() @Length(43, 43) challengeToken: string;
  @ApiProperty() @IsString() @Length(6, 64) code: string;
}
export class MfaCodeDto {
  @ApiProperty() @IsString() @Length(6, 64) code: string;
}
export class MfaSetupDto {
  @ApiProperty() @IsString() @MaxLength(512) password: string;
}
export class MfaSensitiveDto {
  @ApiProperty() @IsString() @MaxLength(512) password: string;
  @ApiProperty() @IsString() @Length(6, 64) code: string;
}
export class AuthConfirmDto {
  @ApiProperty() @IsString() @MaxLength(512) password: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(6, 64) code?: string;
}
export class ChangePasswordDto {
  @ApiProperty() @IsString() @MaxLength(512) currentPassword: string;
  @ApiProperty() @IsString() @MinLength(8) @MaxLength(512) newPassword: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(6, 64) code?: string;
}

class RegisterResultDto {
  @ApiProperty() id: string;
  @ApiProperty() username: string;
}
class RecoveryAcceptedDto {
  @ApiProperty({ example: 'If eligible, instructions will be sent to the confirmed channel.' }) message: string;
}
class AuthUserDto {
  @ApiProperty({ enum: ['en', 'ru'], required: false }) preferredLocale?: 'en' | 'ru';
  @ApiProperty() id: string;
  @ApiProperty() username: string;
  @ApiProperty() displayName: string;
  @ApiProperty({ enum: ['user', 'admin'] }) role: string;
  @ApiProperty({ required: false }) mfaEnabled?: boolean;
}
class AuthSessionDto {
  @ApiProperty({ type: AuthUserDto }) user: AuthUserDto;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}
class LoginResultDto {
  @ApiPropertyOptional({ description: 'Secret session token for the calling server only' }) token?: string;
  @ApiPropertyOptional({ type: AuthUserDto }) user?: AuthUserDto;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiPropertyOptional({ description: 'Password was accepted; verify the one-time challenge with /auth/mfa/verify' }) mfaRequired?: boolean;
  @ApiPropertyOptional({ description: 'One-time challenge token for the second factor; expires in five minutes' }) challengeToken?: string;
}
class MfaSetupResultDto {
  @ApiProperty() secret: string;
  @ApiProperty() otpauthUri: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}
class MfaEnableResultDto {
  @ApiProperty() mfaEnabled: boolean;
  @ApiProperty({ type: [String] }) recoveryCodes: string[];
}
class RecoveryCodesDto {
  @ApiProperty({ type: [String] }) recoveryCodes: string[];
}
class ConfirmResultDto {
  @ApiProperty() confirmationToken: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
}
class SessionItemDto {
  @ApiProperty() id: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiProperty() current: boolean;
}
class SessionListDto {
  @ApiProperty({ type: [SessionItemDto] }) sessions: SessionItemDto[];
}
class AdminAuditEntryDto implements AdminAuditEntry {
  @ApiProperty() id: string;
  @ApiProperty({ format: 'date-time' }) at: string;
  @ApiProperty() action: string;
  @ApiPropertyOptional() actorId?: string;
  @ApiPropertyOptional() actorUsername?: string;
  @ApiPropertyOptional() actorRole?: string;
  @ApiPropertyOptional() targetType?: string;
  @ApiPropertyOptional() targetId?: string;
  @ApiPropertyOptional() reason?: string;
  @ApiPropertyOptional() requestId?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) metadata?: Record<string, unknown>;
}

function requestId(request: Request): string | undefined {
  const value = request.headers['x-request-id'];
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : undefined;
}

@SetMetadata('gurach.private', true)
@Controller('auth')
@ApiTags('auth')
export class AuthController {
  constructor(private readonly sessions: SessionService) {}
  @Public()
  @Header('Cache-Control', 'private, no-store')
  @Post('register')
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiCreatedResponse({ type: RegisterResultDto })
  @ApiForbiddenResponse({ description: 'Public registration is disabled' })
  @ApiStandardErrors({ conflict: true, rateLimited: true })
  register(@Body() dto: RegisterDto) { return this.sessions.register(dto.username, dto.displayName, dto.password); }
  @Public()
  @Header('Cache-Control', 'private, no-store')
  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOkResponse({ type: LoginResultDto })
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  login(@Body() dto: LoginDto) { return this.sessions.login(dto.username, dto.password); }

  @Public()
  @Header('Cache-Control', 'private, no-store')
  @Post('mfa/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOkResponse({ type: LoginResultDto })
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  verifyMfaLogin(@Body() dto: MfaVerifyLoginDto, @Req() request: Request) {
    return this.sessions.verifyMfaLogin(dto.challengeToken, dto.code, requestId(request));
  }

  @Public()
  @Post('recovery/request')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOkResponse({ type: RecoveryAcceptedDto })
  @ApiStandardErrors({ rateLimited: true })
  async requestRecovery(@Body() dto: RecoveryRequestDto) {
    await this.sessions.requestRecovery(dto.username);
    return { message: 'If eligible, instructions will be sent to the confirmed channel.' };
  }

  @Post('recovery/channel')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @ApiNoContentResponse()
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  async requestChannel(@Req() request: ActorRequest, @Body() dto: RecoveryChannelDto) {
    await this.sessions.requestChannel(request.actor, dto.email, dto.password, dto.mfaCode);
  }

  @Public()
  @Post('recovery/verify')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiNoContentResponse()
  @ApiStandardErrors({ rateLimited: true })
  async verifyChannel(@Body() dto: RecoveryTokenDto, @Req() request: Request) {
    await this.sessions.confirmRecovery(dto.token, undefined, requestId(request));
  }

  @Public()
  @Post('recovery/reset')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiNoContentResponse()
  @ApiStandardErrors({ rateLimited: true })
  async resetPassword(@Body() dto: RecoveryResetDto, @Req() request: Request) {
    await this.sessions.confirmRecovery(dto.token, dto.password, requestId(request));
  }

  @Header('Cache-Control', 'private, no-store')
  @Get('me')
  @ApiOkResponse({ type: AuthSessionDto })
  @ApiStandardErrors({ authenticated: true })
  me(@Req() request: ActorRequest) { return this.sessions.authenticate(request.sessionToken); }

  @Header('Cache-Control', 'private, no-store')
  @Post('logout')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiStandardErrors({ authenticated: true })
  async logout(@Req() request: ActorRequest) { await this.sessions.logout(request.sessionToken); }

  @Header('Cache-Control', 'private, no-store')
  @Post('logout-all')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiStandardErrors({ authenticated: true })
  async logoutAll(@Req() request: ActorRequest) {
    await this.sessions.logoutAll(request.actor, requestId(request));
  }

  @Header('Cache-Control', 'private, no-store')
  @Get('sessions')
  @ApiOkResponse({ type: SessionListDto })
  @ApiStandardErrors({ authenticated: true })
  async listSessions(@Req() request: ActorRequest) {
    return { sessions: await this.sessions.listSessions(request.actor, request.sessionToken) };
  }

  @Header('Cache-Control', 'private, no-store')
  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiStandardErrors({ authenticated: true })
  async revokeSession(@Req() request: ActorRequest, @Param('id') id: string) {
    await this.sessions.revokeSession(request.actor, id, requestId(request));
  }

  @Header('Cache-Control', 'private, no-store')
  @Post('confirm')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOkResponse({ type: ConfirmResultDto })
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  confirm(@Req() request: ActorRequest, @Body() dto: AuthConfirmDto) {
    return this.sessions.confirmAction(request.actor, dto.password, dto.code, request.sessionToken);
  }

  @Header('Cache-Control', 'private, no-store')
  @Post('mfa/setup')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOkResponse({ type: MfaSetupResultDto })
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  setupMfa(@Req() request: ActorRequest, @Body() dto: MfaSetupDto) {
    return this.sessions.setupMfa(request.actor, dto.password);
  }

  @Header('Cache-Control', 'private, no-store')
  @Post('mfa/enable')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOkResponse({ type: MfaEnableResultDto })
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  enableMfa(@Req() request: ActorRequest, @Body() dto: MfaCodeDto) {
    return this.sessions.enableMfa(request.actor, dto.code, request.sessionToken);
  }

  @Header('Cache-Control', 'private, no-store')
  @Post('mfa/disable')
  @HttpCode(204)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiNoContentResponse()
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  async disableMfa(@Req() request: ActorRequest, @Body() dto: MfaSensitiveDto) {
    await this.sessions.disableMfa(request.actor, dto.password, dto.code, request.sessionToken, requestId(request));
  }

  @Header('Cache-Control', 'private, no-store')
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOkResponse({ type: RecoveryCodesDto })
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  regenerateRecoveryCodes(@Req() request: ActorRequest, @Body() dto: MfaSensitiveDto) {
    return this.sessions.regenerateRecoveryCodes(request.actor, dto.password, dto.code, requestId(request));
  }

  @Header('Cache-Control', 'private, no-store')
  @Post('password')
  @HttpCode(204)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiNoContentResponse()
  @ApiStandardErrors({ authenticated: true, rateLimited: true })
  async changePassword(@Req() request: ActorRequest, @Body() dto: ChangePasswordDto) {
    await this.sessions.changePassword(
      request.actor, dto.currentPassword, dto.newPassword, dto.code, requestId(request),
    );
  }

  @Header('Cache-Control', 'private, no-store')
  @Get('admin/audit')
  @ApiOkResponse({ type: [AdminAuditEntryDto] })
  @ApiStandardErrors({ authenticated: true })
  adminAudit(@Req() request: ActorRequest) {
    return this.sessions.listAdminAudit(request.actor);
  }
}

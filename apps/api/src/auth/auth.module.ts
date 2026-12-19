import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PermissionCacheService } from '../rbac/permission-cache.service';
import { SecuritySettingsService } from '../security/security-settings.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

@Global()
@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [AuthService, TokenService, PasswordService, PermissionCacheService, SecuritySettingsService],
  exports: [AuthService, TokenService, PasswordService, PermissionCacheService, SecuritySettingsService],
})
export class AuthModule {}

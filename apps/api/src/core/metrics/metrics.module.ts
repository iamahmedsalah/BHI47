import { Module, Global } from '@nestjs/common';
import { RedisMonitor } from '../redis/redis-monitor.service';
import { MetricsService } from './metrics.service';
import { MetricsController } from './metrics.controller';
import { UsersModule } from '../../modules/users/users.module';

@Global()
@Module({
  imports: [UsersModule],
  controllers: [MetricsController],
  providers: [MetricsService, RedisMonitor],
  exports: [MetricsService],
})
export class MetricsModule {}

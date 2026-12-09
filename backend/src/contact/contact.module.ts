import { Module } from '@nestjs/common';
import { ContactController } from './contact.controller';
import { ContactService } from './contact.service';

/** The website's Contact us form. PrismaService comes from the global ServiceProviderModule. */
@Module({
  controllers: [ContactController],
  providers: [ContactService],
})
export class ContactModule {}

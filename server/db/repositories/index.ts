import type { DatabaseHandle } from '../client.js';
import { DagXcomRepository } from './dagXcomRepo.js';
import { IdentityRepository } from './identityRepo.js';
import { JobsRepository } from './jobsRepo.js';
import { OperationsRepository } from './operationsRepo.js';
import { ResultsRepository } from './resultsRepo.js';
import { SecurityRepository } from './securityRepo.js';

export interface Repositories {
  identity: IdentityRepository;
  jobs: JobsRepository;
  dagXcom: DagXcomRepository;
  results: ResultsRepository;
  security: SecurityRepository;
  operations: OperationsRepository;
}

export function createRepositories(handle: DatabaseHandle): Repositories {
  return {
    identity: new IdentityRepository(handle),
    jobs: new JobsRepository(handle),
    dagXcom: new DagXcomRepository(handle),
    results: new ResultsRepository(handle),
    security: new SecurityRepository(handle),
    operations: new OperationsRepository(handle),
  };
}

export {
  DagXcomRepository,
  IdentityRepository,
  JobsRepository,
  OperationsRepository,
  ResultsRepository,
  SecurityRepository,
};

class PipelineError(Exception):
    """Safe to display or store in SQLite."""


class RetryableAcquisitionError(PipelineError):
    pass


class SourceUnavailableError(PipelineError):
    pass


class AuthorizationRequiredError(PipelineError):
    pass


class AnalysisError(PipelineError):
    pass


class PublicationError(PipelineError):
    pass


class ReviewRequiredError(PipelineError):
    pass

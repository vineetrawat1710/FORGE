from __future__ import annotations

import datetime
from sqlalchemy.orm import Session

from app.ai.orchestrator.ai_orchestrator import AIOrchestrator
from app.models.ai import AIConversation, AIMessage
from app.models.user import User
from app.schemas.ai import AIChatResponse, AIDocumentRequest, AIGenerateCodeRequest, AIGenerateRequestResponse, AIExplainResponseRequest, AISearchResponse


class AIService:
    def __init__(self, db: Session, provider=None):
        self.orchestrator = AIOrchestrator(db, provider=provider)

    def generate_request(self, user: User, prompt: str) -> AIGenerateRequestResponse:
        return self.orchestrator.generate_request(user, prompt)

    def explain_response(self, payload: AIExplainResponseRequest) -> AIChatResponse:
        return self.orchestrator.explain_response(payload)

    def generate_code(self, payload: AIGenerateCodeRequest) -> dict[str, str]:
        return self.orchestrator.generate_code(payload)

    def document(self, payload: AIDocumentRequest) -> dict[str, str]:
        return self.orchestrator.document(payload)

    def search(self, user: User, query: str) -> AISearchResponse:
        return self.orchestrator.search(user, query)

    def create_conversation(self, user: User, agent_type: str = "forge", title: str = "New Conversation", workspace_id: str = "default") -> AIConversation:
        conv = AIConversation(user_id=user.id, workspace_id=workspace_id, title=title, agent_type=agent_type)
        self.orchestrator.db.add(conv)
        self.orchestrator.db.commit()
        self.orchestrator.db.refresh(conv)
        return conv

    def get_conversations(self, user: User, agent_type: str = None) -> list[AIConversation]:
        query = self.orchestrator.db.query(AIConversation).filter(AIConversation.user_id == user.id)
        if agent_type:
            query = query.filter(AIConversation.agent_type == agent_type)
        return query.order_by(AIConversation.updated_at.desc()).all()

    def get_conversation(self, user: User, conversation_id: str) -> AIConversation | None:
        return self.orchestrator.db.query(AIConversation).filter(AIConversation.id == conversation_id, AIConversation.user_id == user.id).first()

    def add_message(self, user: User, conversation_id: str, role: str, content: str, metadata_: dict = None) -> AIMessage:
        conv = self.get_conversation(user, conversation_id)
        if not conv:
            raise ValueError("Conversation not found")
        msg = AIMessage(conversation_id=conversation_id, role=role, content=content, metadata_=metadata_)
        self.orchestrator.db.add(msg)
        conv.updated_at = datetime.datetime.utcnow()
        self.orchestrator.db.commit()
        self.orchestrator.db.refresh(msg)
        return msg

    def delete_conversation(self, user: User, conversation_id: str) -> bool:
        conv = self.get_conversation(user, conversation_id)
        if not conv:
            return False
        self.orchestrator.db.delete(conv)
        self.orchestrator.db.commit()
        return True

    def chat(self, user: User, message: str, context_request_id=None, context_collection_id=None, context_environment_id=None, task=None, input_size=0, is_openapi=False, conversation_id=None) -> AIChatResponse:
        # Load conversation history if applicable
        history = []
        agent_type = "forge"
        if conversation_id:
            conv = self.get_conversation(user, conversation_id)
            if conv:
                history = [{"role": msg.role, "content": msg.content} for msg in conv.messages]
                agent_type = conv.agent_type
                
        response = self.orchestrator.chat(user, message, context_request_id, context_collection_id, context_environment_id, task, input_size, is_openapi, history, agent_type)
        
        # Persist if requested
        if conversation_id:
            self.add_message(user, conversation_id, "user", message)
            self.add_message(user, conversation_id, "assistant", response.reply)
            
        return response

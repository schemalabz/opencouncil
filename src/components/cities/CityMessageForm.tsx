import { useState, useEffect, useCallback } from 'react'
import { CityMessage } from '@prisma/client'
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { useTranslations } from 'next-intl'
import { IconInput } from "@/components/admin/icon-input"
import { CityFormSection } from "./CityFormSection"

// Message state type based on Prisma CityMessage but with additional form fields
export type MessageFormState = Omit<CityMessage, 'id' | 'cityId' | 'createdAt' | 'updatedAt'> & {
    hasMessage: boolean;
};

// Default state for message form
const DEFAULT_MESSAGE_STATE: MessageFormState = {
    hasMessage: false,
    emoji: '',
    title: '',
    description: '',
    callToActionText: null,
    callToActionUrl: null,
    callToActionExternal: false,
    isActive: true
};

interface CityMessageFormProps {
    existingMessage?: CityMessage | null;
    onMessageChange?: (messageData: MessageFormState) => void;
    /** The error of the call-to-action link, in the language of the reader. */
    callToActionUrlError?: string | null;
}

export default function CityMessageForm({ existingMessage, onMessageChange, callToActionUrlError }: CityMessageFormProps) {
    const t = useTranslations('CityForm.CityMessageForm')

    // Message state using Prisma type with form additions
    const [messageState, setMessageState] = useState<MessageFormState>(DEFAULT_MESSAGE_STATE);

    // Initialize message state from existing message prop
    useEffect(() => {
        const newState = existingMessage ? {
            ...DEFAULT_MESSAGE_STATE,
            hasMessage: true,
            emoji: existingMessage.emoji,
            title: existingMessage.title,
            description: existingMessage.description,
            callToActionText: existingMessage.callToActionText,
            callToActionUrl: existingMessage.callToActionUrl,
            callToActionExternal: existingMessage.callToActionExternal,
            isActive: existingMessage.isActive
        } : DEFAULT_MESSAGE_STATE;

        setMessageState(newState);
    }, [existingMessage]);

    // Helper function to update message state and notify parent
    const updateMessageState = useCallback((updates: Partial<MessageFormState>) => {
        const newState = { ...messageState, ...updates };
        setMessageState(newState);
        onMessageChange?.(newState);
    }, [messageState, onMessageChange]);

    const status = existingMessage
        ? t('currentMessageStatus', { status: existingMessage.isActive ? t('statusActive') : t('statusInactive') })
        : t('noMessageSet');

    return (
        <CityFormSection title={t('sectionTitle')} hint={status} restricted>
            <div className="space-y-4">

                <div className="flex items-center space-x-2">
                    <Checkbox
                        id="has-message"
                        checked={messageState.hasMessage}
                        onCheckedChange={(checked) => updateMessageState({ hasMessage: checked === true })}
                    />
                    <label htmlFor="has-message" className="text-sm font-medium">
                        {t('enableMessage')}
                    </label>
                </div>

                {messageState.hasMessage && (
                    <>
                        <div className="space-y-2">
                            <label className="text-sm font-medium">{t('icon')}</label>
                            <IconInput
                                value={messageState.emoji}
                                onChange={(value) => updateMessageState({ emoji: value })}
                            />
                        </div>

                        <div className="space-y-2">
                            <label className="text-sm font-medium">{t('title')}</label>
                            <Input
                                placeholder={t('titlePlaceholder')}
                                value={messageState.title}
                                onChange={(e) => updateMessageState({ title: e.target.value })}
                            />
                        </div>

                        <div className="space-y-2">
                            <label className="text-sm font-medium">{t('description')}</label>
                            <textarea
                                placeholder={t('descriptionPlaceholder')}
                                value={messageState.description}
                                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => updateMessageState({ description: e.target.value })}
                                rows={3}
                                className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                            />
                        </div>

                        <div className="space-y-2">
                            <label className="text-sm font-medium">{t('callToAction')}</label>
                            <Input
                                placeholder={t('callToActionPlaceholder')}
                                value={messageState.callToActionText || ''}
                                onChange={(e) => updateMessageState({ callToActionText: e.target.value || null })}
                            />
                            {messageState.callToActionText && (
                                <>
                                    <Input
                                        placeholder={t('urlPlaceholder')}
                                        value={messageState.callToActionUrl || ''}
                                        onChange={(e) => updateMessageState({ callToActionUrl: e.target.value || null })}
                                        aria-invalid={callToActionUrlError ? true : undefined}
                                    />
                                    {callToActionUrlError && (
                                        <p className="text-sm font-medium text-destructive">{callToActionUrlError}</p>
                                    )}
                                    <div className="flex items-center space-x-2">
                                        <Checkbox
                                            id="external-link"
                                            checked={messageState.callToActionExternal}
                                            onCheckedChange={(checked) => updateMessageState({ callToActionExternal: checked === true })}
                                        />
                                        <label htmlFor="external-link" className="text-sm">
                                            {t('externalLink')}
                                        </label>
                                    </div>
                                </>
                            )}
                        </div>

                        <div className="flex items-center space-x-2">
                            <Checkbox
                                id="message-active"
                                checked={messageState.isActive}
                                onCheckedChange={(checked) => updateMessageState({ isActive: checked === true })}
                            />
                            <label htmlFor="message-active" className="text-sm">
                                {t('activeLabel')}
                            </label>
                        </div>
                        {!messageState.isActive && (
                            <div className="text-xs text-muted-foreground">
                                {t('inactiveDescription')}
                            </div>
                        )}
                    </>
                )}
            </div>
        </CityFormSection>
    );
}

"use client"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Pagination } from "@/components/ui/pagination"
import { CityCombobox, type CityComboboxOption } from "@/components/cities/CityCombobox"
import { PlusIcon, Search } from "lucide-react"
import { useState, useEffect, useMemo } from "react"
import { UserDialog } from "@/components/admin/users/user-dialog"
import { toast } from "@/hooks/use-toast"
import { UserStats } from "@/components/admin/users/user-stats"
import { AnalyticsDashboard } from "@/components/admin/users/analytics-dashboard"
import { ExpandableUserRow } from "@/components/admin/users/expandable-user-row"
import { UserWithRelations } from "@/lib/db/users"
import { clampPage, pageSlice, totalPagesOf } from '@/lib/zod-schemas/listQuery'
import { AdminPage, AdminPageHeader } from "@/components/admin/AdminPage"
import { Skeleton } from "@/components/ui/skeleton"

const PAGE_SIZE = 20

export default function UsersPage() {
    const [users, setUsers] = useState<UserWithRelations[]>([])
    const [dialogOpen, setDialogOpen] = useState(false)
    const [selectedUser, setSelectedUser] = useState<UserWithRelations | undefined>()
    const [userToDelete, setUserToDelete] = useState<UserWithRelations | null>(null)
    const [loading, setLoading] = useState(true)
    const [deleting, setDeleting] = useState(false)
    const [resendingInvite, setResendingInvite] = useState<string | null>(null)
    const [searchQuery, setSearchQuery] = useState("")
    const [cityId, setCityId] = useState<string | null>(null)
    const [kind, setKind] = useState<"either" | "petitions" | "signups">("either")
    const [page, setPage] = useState(1)

    // Calculate enhanced stats
    const totalUsers = users.length
    const onboardedUsers = users.filter(user => user.onboarded).length
    const contactableUsers = users.filter(user => user.allowProductUpdates).length
    const usersWithNotifications = users.filter(user => user.notificationPreferences.length > 0).length
    const usersWithPetitions = users.filter(user => user.petitions.length > 0).length
    
    // Calculate new users this week and month
    const weekAgo = new Date()
    weekAgo.setDate(weekAgo.getDate() - 7)
    const monthAgo = new Date()
    monthAgo.setMonth(monthAgo.getMonth() - 1)
    
    const newUsersThisWeek = users.filter(user => new Date(user.createdAt) >= weekAgo).length
    const newUsersThisMonth = users.filter(user => new Date(user.createdAt) >= monthAgo).length

    // The stats and the Cities card read every user. The table reads the
    // city filtered list when a city filter stands, and the search then
    // narrows that list, so both conditions hold at once. The city filter
    // runs on the loaded list, which already carries each petition city
    // and each notification preference city.
    const hasCityFilter = cityId !== null
    const listedUsers = cityId
        ? users.filter(user =>
            (kind !== "signups" && user.petitions.some(p => p.city.id === cityId)) ||
            (kind !== "petitions" && user.notificationPreferences.some(p => p.city.id === cityId)))
        : users
    const cities = useMemo(() => {
        const byId = new Map<string, CityComboboxOption>()
        users.forEach(user => {
            user.petitions.forEach(petition => byId.set(petition.city.id, petition.city))
            user.notificationPreferences.forEach(preference => byId.set(preference.city.id, preference.city))
        })
        return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
    }, [users])

    // Search + client-side pagination for the users table
    const query = searchQuery.trim().toLowerCase()
    const filteredUsers = query
        ? listedUsers.filter(user =>
            user.name?.toLowerCase().includes(query) ||
            user.email.toLowerCase().includes(query))
        : listedUsers
    const totalPages = totalPagesOf(filteredUsers.length, PAGE_SIZE)
    // Clamp instead of resetting via effect so deletions and narrowing
    // searches can't leave us on a page that no longer exists.
    const currentPage = clampPage(page, filteredUsers.length, PAGE_SIZE)
    const pagedUsers = pageSlice(filteredUsers, currentPage, PAGE_SIZE)

    async function refreshUsers() {
        try {
            const response = await fetch("/api/admin/users")
            if (!response.ok) throw new Error("Failed to fetch users")
            const data = await response.json()
            setUsers(data)
        } catch (error) {
            console.error("Failed to fetch users:", error)
            toast({
                title: "Error",
                description: "Failed to fetch users",
                variant: "destructive",
            })
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        refreshUsers()
    }, [])

    function onCreateUser() {
        setSelectedUser(undefined)
        setDialogOpen(true)
    }

    function onEditUser(user: UserWithRelations) {
        setSelectedUser(user)
        setDialogOpen(true)
    }

    function onDeleteUser(user: UserWithRelations) {
        setUserToDelete(user)
    }

    async function handleConfirmDelete() {
        if (!userToDelete) return
        setDeleting(true)

        try {
            const response = await fetch(`/api/admin/users/${userToDelete.id}`, {
                method: 'DELETE',
            })

            if (!response.ok) {
                const errorData = await response.json().catch(() => null)
                throw new Error(errorData?.error || 'Failed to delete user')
            }

            toast({
                title: "Success",
                description: `User "${userToDelete.name || userToDelete.email}" has been deleted.`,
            })

            setDialogOpen(false) // Close the edit dialog
            refreshUsers()
        } catch (error) {
            console.error("Failed to delete user:", error)
            toast({
                title: "Error",
                description: error instanceof Error ? error.message : "An unknown error occurred.",
                variant: "destructive",
            })
        } finally {
            setDeleting(false)
            setUserToDelete(null)
        }
    }

    async function onResendInvite(userId: string) {
        setResendingInvite(userId)
        try {
            const response = await fetch(`/api/admin/users/${userId}/resend-invite`, {
                method: "POST",
            })

            if (!response.ok) throw new Error("Failed to resend invite")

            toast({
                title: "Success",
                description: "Invite resent successfully",
            })
        } catch (error) {
            console.error("Failed to resend invite:", error)
            toast({
                title: "Error",
                description: "Failed to resend invite",
                variant: "destructive",
            })
        } finally {
            setResendingInvite(null)
        }
    }

    if (loading) {
        return (
            <AdminPage>
                <AdminPageHeader title="Users" />
                <div className="space-y-6" role="status" aria-label="Loading">
                    <Skeleton className="h-28 w-full rounded-xl" />
                    <Skeleton className="h-80 w-full rounded-xl" />
                    <Skeleton className="h-96 w-full rounded-xl" />
                </div>
            </AdminPage>
        )
    }

    return (
        <AdminPage>
            <AdminPageHeader title="Users" actions={
                <Button onClick={onCreateUser}>
                    <PlusIcon className="mr-2 h-4 w-4" />
                    Create user
                </Button>
            } />

            {/* Enhanced User Stats */}
            <UserStats
                totalUsers={totalUsers}
                onboardedUsers={onboardedUsers}
                contactableUsers={contactableUsers}
                usersWithNotifications={usersWithNotifications}
                usersWithPetitions={usersWithPetitions}
                newUsersThisWeek={newUsersThisWeek}
                newUsersThisMonth={newUsersThisMonth}
            />

            {/* Analytics Dashboard */}
            <AnalyticsDashboard users={users} />

            {/* Enhanced Users Table with Expandable Rows */}
            <Card>
                <CardHeader>
                    <div className="flex items-center justify-between gap-4 flex-wrap">
                        <CardTitle>All users <span className="ml-1 text-muted-foreground">{filteredUsers.length}</span></CardTitle>
                        <div className="relative w-full sm:w-72">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <Input
                                placeholder="Search by name or email"
                                value={searchQuery}
                                onChange={(e) => {
                                    setSearchQuery(e.target.value)
                                    setPage(1)
                                }}
                                className="pl-8"
                            />
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-4">
                        <div className="w-full sm:w-56">
                            <CityCombobox
                                cities={cities}
                                value={cityId}
                                onChange={(value) => { setCityId(value); setPage(1) }}
                                nullOption="All cities"
                            />
                        </div>
                        <div role="group" aria-label="User kind" className="flex flex-wrap gap-2">
                            {([
                                ["either", "Either"],
                                ["petitions", "Petitions"],
                                ["signups", "Signups"],
                            ] as const).map(([value, label]) => (
                                <Button
                                    key={value}
                                    type="button"
                                    variant={kind === value ? "secondary" : "outline"}
                                    aria-pressed={kind === value}
                                    disabled={cityId === null}
                                    onClick={() => { setKind(value); setPage(1) }}
                                >
                                    {label}
                                </Button>
                            ))}
                        </div>
                    </div>
                </CardHeader>
                <CardContent>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-12"></TableHead>
                                <TableHead>User</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Contact</TableHead>
                                <TableHead>Activity</TableHead>
                                <TableHead>Registered</TableHead>
                                <TableHead>Actions</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {pagedUsers.length === 0 ? (
                                <TableRow>
                                    <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                                        {query ? "No users match your search." : hasCityFilter ? "No users match the city filters." : "No users yet."}
                                    </TableCell>
                                </TableRow>
                            ) : (
                                pagedUsers.map((user) => (
                                    <ExpandableUserRow
                                        key={user.id}
                                        user={user}
                                        onEdit={onEditUser}
                                        onResendInvite={onResendInvite}
                                        resendingInvite={resendingInvite}
                                    />
                                ))
                            )}
                        </TableBody>
                    </Table>
                    <Pagination
                        page={currentPage}
                        totalPages={totalPages}
                        onPageChange={setPage}
                    />
                </CardContent>
            </Card>

            <UserDialog
                open={dialogOpen}
                onOpenChange={(open) => {
                    setDialogOpen(open)
                    if (!open) {
                        refreshUsers()
                    }
                }}
                user={selectedUser}
                onDelete={onDeleteUser}
            />

            <Dialog open={!!userToDelete} onOpenChange={() => setUserToDelete(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Are you absolutely sure?</DialogTitle>
                        <DialogDescription>
                            This action cannot be undone. This will permanently delete the user account
                            for <span className="font-semibold">{userToDelete?.name || userToDelete?.email}</span>.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <DialogClose asChild>
                            <Button variant="outline" disabled={deleting}>Cancel</Button>
                        </DialogClose>
                        <Button onClick={handleConfirmDelete} disabled={deleting}>
                            {deleting ? 'Deleting...' : 'Yes, delete user'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </AdminPage>
    )
} 